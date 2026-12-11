const fs = require("node:fs");
const path = require("node:path");
const { gzipSync } = require("node:zlib");

const ROOT = process.cwd();

const CLIENT_BOUNDARY_REPORT_PATH = "reports/quality/client-boundary.json";

function toRepoPath(rootDir, absolutePath) {
  return path.relative(rootDir, absolutePath).split(path.sep).join("/");
}

function writeClientBoundaryReport(rootDir, payload) {
  const reportFile = path.join(rootDir, CLIENT_BOUNDARY_REPORT_PATH);
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}
const BUILD_CHUNKS_DIR = ".next/static/chunks";
const INQUIRY_FORM_SOURCE = "src/components/forms/inquiry-form.tsx";
const INQUIRY_FORM_CHUNK_MARKER = 'data-lead-path":"api-inquiry"';

const FORBIDDEN_BUILD_SOURCE_PATTERNS = [
  { label: "zod", test: (source) => /(?:^|\/)zod(?:\/|$)/.test(source) },
  {
    label: "lib/env",
    test: (source) => /src\/lib\/env(?:\.|$)/.test(source),
  },
  {
    label: "single-site",
    test: (source) => /single-site(?:-|\.|$)/.test(source),
  },
  {
    label: "inquiry-form-static-fallback",
    test: (source) => /inquiry-form-static-fallback/.test(source),
  },
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function listChunkScripts(chunksDir) {
  return fs
    .readdirSync(chunksDir)
    .filter((name) => name.endsWith(".js") && !name.endsWith(".js.map"))
    .map((name) => path.join(chunksDir, name));
}

function chunkContainsInquiryFormMarker(chunkPath) {
  return fs.readFileSync(chunkPath, "utf8").includes(INQUIRY_FORM_CHUNK_MARKER);
}

// Turbopack 可能产出带 sections 的 index map（可嵌套），顶层 sources 为空。
// 逐层收集各段 sources；合法的空 sources 数组保留为有效，
// 读不出来源的结构记为错误，使检查失败而不是被当作空列表放过。
function collectSourceMapSources(sourceMap, location = "sourcemap") {
  if (
    sourceMap === null ||
    typeof sourceMap !== "object" ||
    Array.isArray(sourceMap)
  ) {
    return { sources: [], errors: [`${location} is not an object`] };
  }

  const hasSources = "sources" in sourceMap;
  const hasSections = "sections" in sourceMap;
  if (!hasSources && !hasSections) {
    return {
      sources: [],
      errors: [`${location} has neither a sources array nor sections`],
    };
  }

  const sources = [];
  const errors = [];
  if (hasSources) {
    if (!Array.isArray(sourceMap.sources)) {
      errors.push(`${location}.sources is not an array`);
    } else {
      for (const [index, source] of sourceMap.sources.entries()) {
        if (typeof source === "string") {
          sources.push(source);
        } else {
          errors.push(`${location}.sources[${index}] is not a string`);
        }
      }
    }
  }
  if (hasSections && !Array.isArray(sourceMap.sections)) {
    errors.push(`${location}.sections is not an array`);
  } else if (hasSections) {
    for (const [index, section] of sourceMap.sections.entries()) {
      const nested = collectSourceMapSources(
        section?.map,
        location === "sourcemap"
          ? `sections[${index}].map`
          : `${location}.sections[${index}].map`,
      );
      sources.push(...nested.sources);
      errors.push(...nested.errors);
    }
  }

  return { sources, errors };
}

function mapReferencesInquiryFormSources(sources) {
  return sources.some((source) => source.includes(INQUIRY_FORM_SOURCE));
}

function parseChunkSourceMappingUrl(chunkSource) {
  const matches = [...chunkSource.matchAll(/\/\/# sourceMappingURL=(.+)$/gm)];
  if (matches.length === 0) {
    return {
      error:
        "InquiryForm client chunk is missing //# sourceMappingURL declaration",
    };
  }
  if (matches.length > 1) {
    return {
      error:
        "InquiryForm client chunk has multiple //# sourceMappingURL declarations",
    };
  }

  const sourceMappingUrl = matches[0][1].trim();
  if (/^(?:data:|https?:|\/\/)/i.test(sourceMappingUrl)) {
    return {
      error: `InquiryForm client chunk sourceMappingURL must be a local relative path, got "${sourceMappingUrl}"`,
    };
  }
  if (path.isAbsolute(sourceMappingUrl) || sourceMappingUrl.includes("..")) {
    return {
      error: `InquiryForm client chunk sourceMappingURL must stay inside .next/static/chunks, got "${sourceMappingUrl}"`,
    };
  }

  return { sourceMappingUrl };
}

function resolveChunkSourceMapPath(chunksDir, chunkPath, chunkSource) {
  const parsed = parseChunkSourceMappingUrl(chunkSource);
  if (parsed.error) {
    return { error: parsed.error };
  }

  const mapPath = path.resolve(
    path.dirname(chunkPath),
    parsed.sourceMappingUrl,
  );
  const relativeMapPath = path.relative(chunksDir, mapPath);
  if (relativeMapPath.startsWith("..") || path.isAbsolute(relativeMapPath)) {
    return {
      error: `InquiryForm client chunk sourceMappingURL resolves outside .next/static/chunks: ${parsed.sourceMappingUrl}`,
    };
  }
  if (!fs.existsSync(mapPath)) {
    return {
      error: `InquiryForm client chunk sourceMappingURL target does not exist: ${parsed.sourceMappingUrl}`,
    };
  }

  return { mapPath };
}

function collectForbiddenBuildSources(sources) {
  return sources.flatMap((source) =>
    FORBIDDEN_BUILD_SOURCE_PATTERNS.filter((pattern) =>
      pattern.test(source),
    ).map((pattern) => `${pattern.label}: ${source}`),
  );
}

function createBuildArtifactError(message) {
  return { error: message };
}

function collectInquiryFormBuildArtifactFindings(
  rootDir = ROOT,
  buildChunksDir = BUILD_CHUNKS_DIR,
) {
  const chunksDir = path.join(rootDir, buildChunksDir);
  if (!fs.existsSync(chunksDir)) {
    return [
      createBuildArtifactError(
        `missing Next.js client chunk output at ${buildChunksDir}; run pnpm build first`,
      ),
    ];
  }

  const inquiryChunks = listChunkScripts(chunksDir).filter((chunkPath) =>
    chunkContainsInquiryFormMarker(chunkPath),
  );
  const findings = [];

  if (inquiryChunks.length !== 1) {
    findings.push(
      createBuildArtifactError(
        inquiryChunks.length === 0
          ? `no client chunk contains InquiryForm marker ${INQUIRY_FORM_CHUNK_MARKER}`
          : `expected exactly one InquiryForm client chunk, found ${inquiryChunks.length}`,
      ),
    );
    return findings;
  }

  const chunkPath = inquiryChunks[0];
  const chunkBytes = fs.readFileSync(chunkPath);
  const chunkSource = chunkBytes.toString("utf8");
  const resolvedMap = resolveChunkSourceMapPath(
    chunksDir,
    chunkPath,
    chunkSource,
  );
  if (resolvedMap.error) {
    findings.push(createBuildArtifactError(resolvedMap.error));
    return findings;
  }

  const mapPath = resolvedMap.mapPath;
  const { sources, errors: sourceMapErrors } = collectSourceMapSources(
    readJson(mapPath),
  );
  for (const sourceMapError of sourceMapErrors) {
    findings.push(
      createBuildArtifactError(
        `unreadable InquiryForm client chunk sourcemap: ${sourceMapError}`,
      ),
    );
  }
  if (!mapReferencesInquiryFormSources(sources)) {
    findings.push(
      createBuildArtifactError(
        `InquiryForm client chunk sourcemap does not reference ${INQUIRY_FORM_SOURCE}`,
      ),
    );
  }

  const forbiddenSources = collectForbiddenBuildSources(sources);
  for (const forbiddenSource of forbiddenSources) {
    findings.push(
      createBuildArtifactError(
        `forbidden InquiryForm client dependency in sourcemap: ${forbiddenSource}`,
      ),
    );
  }

  const rawBytes = chunkBytes.byteLength;

  if (findings.length > 0) {
    return findings;
  }

  return {
    status: "passed",
    scope: "single-marker-chunk",
    reportPath: CLIENT_BOUNDARY_REPORT_PATH,
    mapPath: toRepoPath(rootDir, mapPath),
    chunkPath: toRepoPath(rootDir, chunkPath),
    rawBytes,
    gzipBytes: gzipSync(chunkBytes).length,
    forbiddenSources: [],
  };
}

function runInquiryFormBuildArtifactCheck(rootDir = ROOT) {
  const result = collectInquiryFormBuildArtifactFindings(rootDir);

  if (Array.isArray(result)) {
    writeClientBoundaryReport(rootDir, {
      createdAt: new Date().toISOString(),
      status: "failed",
      reportPath: CLIENT_BOUNDARY_REPORT_PATH,
      mode: "build-artifacts",
      findings: result,
    });
    return { status: "failed", findings: result };
  }

  writeClientBoundaryReport(rootDir, {
    createdAt: new Date().toISOString(),
    mode: "build-artifacts",
    ...result,
  });

  return result;
}

function runClientBoundaryBuildArtifactsCli(rootDir = ROOT) {
  const result = runInquiryFormBuildArtifactCheck(rootDir);

  if (result.status === "failed") {
    console.error("[client-boundary-build-artifacts] failed");
    for (const finding of result.findings) {
      console.error(`- ${finding.error}`);
    }
    return false;
  }

  console.log(
    `[client-boundary-build-artifacts] passed (single marker chunk, not total transfer): ${result.chunkPath} raw=${result.rawBytes} gzip=${result.gzipBytes} forbidden=[]`,
  );
  return true;
}

function runClientBoundaryCli(argv = []) {
  if (!argv.includes("--build-artifacts")) {
    console.error(
      "Usage: node scripts/quality/checks/client-boundary.js --build-artifacts",
    );
    return false;
  }

  return runClientBoundaryBuildArtifactsCli(ROOT);
}

if (require.main === module) {
  if (!runClientBoundaryCli(process.argv.slice(2))) process.exitCode = 1;
}

module.exports = {
  INQUIRY_FORM_CHUNK_MARKER,
  INQUIRY_FORM_SOURCE,
  collectForbiddenBuildSources,
  collectInquiryFormBuildArtifactFindings,
  runInquiryFormBuildArtifactCheck,
};
