import { generate } from "./entities.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync, brotliCompressSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, "..");
const repoDir = path.resolve(pkgDir, "../..");
const distDir = path.join(pkgDir, "dist");
const siteDir = path.join(repoDir, "site");
const weightsSrc = path.join(pkgDir, "weights", "tiny.bin");

const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
const define = { __WEBXTRACT_VERSION__: JSON.stringify(pkg.name + "-" + pkg.version) };

const nmCandidates = [
  process.env.V2_MODULES,
  path.join(pkgDir, "node_modules"),
  path.resolve(repoDir, "../eng-universe/packages/dom-extractor/node_modules"),
].filter(Boolean);
const nm = nmCandidates.find((d) => fs.existsSync(path.join(d, "esbuild/lib/main.js")));
if (!nm) {
  throw Error("Could not find node_modules with esbuild. Run `npm install` first.");
}

const { build } = await import(pathToFileURL(path.join(nm, "esbuild/lib/main.js")));
const entities = fs.existsSync(path.join(nm, "htmlparser2/node_modules/entities"))
  ? path.join(nm, "htmlparser2/node_modules/entities")
  : path.join(nm, "entities");

const MANGLE =
  /^(?:cardHeadingLink|cardContainerIds|cardItemIds|numBlocks|nodeToBlock|firstJldHeadline|totalBlocks|totalLink|visibleBlocks|numPBlocks|numProse|ogTypeIsArticle|urlListing|bestH1Words|firstProsePos|textToLinkRatio|pToARatio|articleTagCount|repeatedCardCount|inLinkAncestor|textTokens|pageContext|specialIndex|currentIndex|openTagStart|startOfSection|entityDecoder|lowerCaseTagNames|lowerCaseAttributeNames|recognizeSelfClosing|onattribend|onattribdata|onattribname|onattribentity|onopentagname|onopentagend|ontextentity|readableText|rawText|runBodyHybrid|runRanker|runDateHybrid|runAuthorHybrid|blockId$|blockProbs|isArticleProb|pageScore|specialist|precise|retry|runtime|stock$|sectionStart|sequenceIndex|currentSequence|startIndex|endIndex|treeIndex|baseState|runConsumed|entityStart|fastForwardTo|bufferOffset|foreignContext|decodeMode|startEntity|isSpecial|attribname|attribvalue|writeIndex|emitCodePoint|onclosetag|ontext|onopentag|onattrib|onselfclosingtag|onprocessinginstruction|oncomment|oncdata|tokenizer|isHidden|isSrOnly|nodeId|blockIdx|rawMatch|inCode|inForm|findAll|ancestry|candidates|ancestors|descendants|iterElements|charCount|linkCount|overallLinkWordRatio|normKey|nameQuality|contextFlags|spacedText|displayRank|formatKind|fullmatch|filteredChunks|entityType|canonicalUrl|pageTitleStripped|ogSiteName|twitterTitle|rawValue|sourceKey|structuredBody|visible(?:In|Is|Mentions)|block(?:Features|InCard|IsProse|NodeIds|TextTokens)|dateBlockIndices|pageFeatures|nameTokens|nearProseEnd|is(?:Ambiguous|ArticleType|EpochMs|FirstHeading|InsideLink|LinkToHome|ModifiedOnly|PressDateline|TextlessTime)|rawExamples|timeTagCount|totalVisibleWords|matchesUrlDate|nodeToBlockIdx|bestHeadingIdx|contextTokens|has[A-NP-Z]|had[A-Z]|in(?:Article|Main|Meta|Header|Footer|Nav|Related|Jsonld|Twitter|Button|Repeated|Avatar|Heading|Head|Address|Comment|Time|Editors|Aside|Body)|seen(?:In|Visible)|jsonld|best(?:Heading|Title|Tag)|before(?:Title|Main)|after(?:Title|Main)|min(?:Abs|Prose|Dist|Rel|Dom)|max(?:Group|Contiguous)|prose(?:Start|End)|chromeClass|extractionClass|meta(?:Authors|InHead|Dates)|blockIndices|wordCount|linkWordCount|visibleSightings|is(?:OrgLike|CategoryOrTagHref|PureSecondaryRoleCard))/;

const baseAlias = {
  htmlparser2: path.join(nm, "htmlparser2/dist/esm/Parser.js"),
  entitiesDirect: path.join(entities, "dist/esm/decode.js"),
};

fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(siteDir, { recursive: true });

// Preserve the exact HTML entity lookup table. Its base64 representation
// compresses poorly with gzip. Decode this static data once at module load.
const compactEntities = {
  name: "compact-entities",
  setup(b) {
    b.onLoad({ filter: /[/\\]generated[/\\]decode-data-html\.js$/ }, async ({path: file}) => {
      const { htmlDecodeTree } = await import(pathToFileURL(file));
      return generate(htmlDecodeTree, b.initialOptions.platform === "browser");
    });
  },
};

// 1. Node ESM bundle (dist/index.js + dist/tiny.bin + dist/index.d.ts)
const nodeBuilt = await build({
  entryPoints: [path.join(pkgDir, "src/index.js")],
  bundle: true,
  define,
  mangleProps: MANGLE,
  alias: baseAlias,
  plugins: [compactEntities],
  platform: "node",
  target: "node20",
  format: "esm",
  charset: "utf8",
  minify: true,
  write: false,
  legalComments: "none",
});
fs.writeFileSync(path.join(distDir, "index.js"), nodeBuilt.outputFiles[0].contents);
fs.copyFileSync(path.join(pkgDir, "src/index.d.ts"), path.join(distDir, "index.d.ts"));
fs.copyFileSync(weightsSrc, path.join(distDir, "tiny.bin"));

await build({
  entryPoints: [path.join(pkgDir, "src/batch.js")],
  outfile: path.join(distDir, "batch.js"),
  platform: "node", target: "node20", format: "esm", minify: true,
});
fs.copyFileSync(path.join(pkgDir, "src/batch.d.ts"), path.join(distDir, "batch.d.ts"));

// 2. Browser ESM bundle for /site (site/webxtract.browser.mjs + site/tiny.bin)
const browserCompactPlugin = {
  name: "browser-compact",
  setup(b) {
    b.onResolve({ filter: /^\.\/compact\.js$/ }, () => ({
      path: path.join(pkgDir, "src/compact-browser.js"),
    }));
  },
};
const browserBuilt = await build({
  entryPoints: [path.join(pkgDir, "src/browser.js")],
  bundle: true,
  define,
  mangleProps: MANGLE,
  alias: baseAlias,
  plugins: [browserCompactPlugin, compactEntities],
  platform: "browser",
  target: "es2022",
  format: "esm",
  charset: "utf8",
  minify: true,
  write: false,
  legalComments: "none",
});
fs.writeFileSync(path.join(siteDir, "webxtract.browser.mjs"), browserBuilt.outputFiles[0].contents);
fs.copyFileSync(weightsSrc, path.join(siteDir, "tiny.bin"));

function sizes(f) {
  const b = fs.readFileSync(f);
  return {
    raw: b.length,
    gzip: gzipSync(b, { level: 9 }).length,
    brotli: brotliCompressSync(b).length,
  };
}

const jsSz = sizes(path.join(distDir, "index.js"));
const binSz = sizes(path.join(distDir, "tiny.bin"));
console.log(
  `Node bundle: raw=${jsSz.raw + binSz.raw} B | gzip=${jsSz.gzip + binSz.gzip} B | brotli=${jsSz.brotli + binSz.brotli} B`,
);
const brSz = sizes(path.join(siteDir, "webxtract.browser.mjs"));
console.log(
  `Browser bundle: raw=${brSz.raw + binSz.raw} B | gzip=${brSz.gzip + binSz.gzip} B | brotli=${brSz.brotli + binSz.brotli} B`,
);
