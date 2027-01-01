/**
 * @file portalBuildCompare.test.ts
 * @description Pins `scripts/testing/portal-build-compare.mjs`, the comparison of what both portals
 *   emit for the browser at two commits of one tree. `--compare` is driven as a process over
 *   records a case writes in its scratch directory, their scripts real emitted chunks or real lines
 *   of them. `--record` is driven as a process over a scratch repository that holds a copy of the
 *   command and of the modules it imports, with doubles of `pnpm` and `git` alone on `PATH`: the
 *   `pnpm` double writes the portals' output a case gives it and logs each call with its
 *   environment; the `git` double logs each call and runs the real git. CI's build, its command
 *   and its four variables, is read from the `size-limit` job of `.github/workflows/audit.yml`, so
 *   a change on either side alone turns a case red. No case builds a portal or reads the network,
 *   and each removes its scratch directory.
 * @layer infrastructure
 */
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scriptBeside } from "./scriptBeside.test-helpers.js";
import {
  collectionOf,
  readMapping,
  readSequence,
  scalarOf,
  type Mapping,
} from "../../../../../scripts/testing/lib/workflow-yaml.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = findMonorepoRoot(HERE);
const SCRIPT = path.join("scripts", "testing", "portal-build-compare.mjs");
const COMMAND = path.join(REPO_ROOT, SCRIPT);
const AUDIT = ".github/workflows/audit.yml";
/** The function the command's own git calls run through, which drops the variables of another repository. */
const { gitEnvironment: withoutForeignGit } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/git-environment.mjs")
)) as { gitEnvironment: (environment?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv };

const PREFIX = "portal-build-compare: ";
const USAGE = [
  "usage: node scripts/testing/portal-build-compare.mjs --record <dir>",
  "       node scripts/testing/portal-build-compare.mjs --compare <base dir> <tip dir>",
  "order: 1. at the tip: --record <tip-a>, --record <tip-b>, --compare <tip-a> <tip-b>; a build that is",
  "          not repeatable (exit 1) makes the next comparison worthless",
  "       2. check the base out in the same worktree, pnpm install --frozen-lockfile, --record <base>",
  "       3. --compare <base> <tip-a>",
  "       4. check the tip out again and pnpm install --frozen-lockfile",
];
/** A value the caller's environment carries, which no build, record or log may hold. */
const SENTINEL = "portal-build-compare-suite-sentinel-value";
const ADMIN_CHECK = "admin · all client chunks (aggregate)";
const CLIENT_CHECK = "client · all client chunks (aggregate)";
const BASE_COMMIT = "1".repeat(40);
const TIP_COMMIT = "2".repeat(40);
const TREE = "/work/omni-post";
const ADMIN_ID = "ffmQnfzNR4yEI1uvFxvUy";
const CLIENT_ID = "tYWBXoOxDY_oK83WBfymC";
const DEBUG_ID = "0ec640ef-95b5-8939-3ae1-777cea32dc38";
const OTHER_DEBUG_ID = "7d2b8c1e-4a0f-49c3-b5e6-0f1a2b3c4d5e";
const THIRD_DEBUG_ID = "c3a91f04-6b2e-4d7a-8e15-92b0d4f6a8c1";

/** The line Sentry's debug-id injection opens every emitted script with, as both portals emit it. */
const sentryPrologue = (debugId: string): string =>
  `;!function(){try { var e="undefined"!=typeof globalThis?globalThis:"undefined"!=typeof global?global:"undefined"!=typeof window?window:"undefined"!=typeof self?self:{},n=(new e.Error).stack;n&&((e._debugIds|| (e._debugIds={}))[n]="${debugId}")}catch(e){}}();`;

/** An emitted script: Sentry's prologue, Turbopack's chunk and the closing debug-id comment. */
const chunk = (body: string, debugId = DEBUG_ID): string =>
  [sentryPrologue(debugId), body, "", `//# debugId=${debugId}`].join("\n");

/** A chunk as Turbopack writes it: the script it names, then each factory after the ids it declares. */
const turbopack = (elements: string): string =>
  `(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,${elements}]);`;
/** One factory declaring the modules the admin chunk and the loader name, several ids before it. */
const DECLARING = '49449,27129,39889,18832,4702,52254,e=>{"use strict"}';
/** The chunk of the admin portal's `static/chunks/2m5aifznu-bir.js`. */
const ADMIN_BODY =
  '(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,59395,t=>{"use strict";var e=t.i(49449),i=t.i(27129),s=t.i(39889),r=t.i(18832);t.s(["default",0,function(){let t=(0,i.useTranslations)("security");return(0,e.jsxs)("div",{children:[(0,e.jsx)(r.PageHeader,{title:t("rbac.title"),description:t("rbac.description")}),(0,e.jsx)(s.default,{})]})}])}]);';
/** A factory of the admin portal's `static/chunks/074883tgddfph.js`, from the `}` that ends the one before it. */
const CLOCK_FACTORY =
  '},16520,e=>{"use strict";let t=(0,e.i(4702).default)("clock",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"M12 6v6l4 2",key:"mmk7yg"}]]);e.s(["Clock",0,t],16520)}';
/** The admin chunk with the clock factory after its own, as Turbopack writes two factories. */
const TWO_FACTORIES = `${ADMIN_BODY.slice(0, -"}]);".length)}${CLOCK_FACTORY}]);`;
/** The admin chunk with a last factory that declares the modules it imports. */
const ADMIN_DECLARED = `${ADMIN_BODY.slice(0, -"]);".length)},${DECLARING}]);`;
/** The first factory of the admin portal's loader chunk `static/chunks/357uovnyq5l4b.js`. */
const loaderBody = (first: string, second: string): string =>
  `(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,93637,s=>{s.v(t=>Promise.all(["static/chunks/${first}","static/chunks/${second}"].map(t=>s.l(t))).then(()=>t(52254)))}]);`;
/** The chunk of the client portal's `static/chunks/3h8w9xmvzmdsx.js`. */
const CLIENT_BODY =
  '(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,89718,e=>{"use strict";var t=e.i(49449),i=e.i(27129);e.i(16233);var o=e.i(91256);e.i(3335);var r=e.i(8536),s=e.i(63884);e.s(["default",0,function(){let e=(0,i.useTranslations)("instagram"),{projectId:n,accountId:a}=(0,s.useProject)(),c=t=>{(0,o.toast)({title:e("comingSoonTitle"),description:e("comingSoonDescription",{feature:t})})};return(0,t.jsx)("div",{className:"h-screen",children:(0,t.jsx)(r.StoriesEditor,{projectId:n,accountId:a,onSave:()=>c(e("featureSave")),onSchedule:()=>c(e("featureSchedule")),onPublish:()=>c(e("featurePublish")),onError:t=>(0,o.toast)({title:e("storiesEditorError"),description:t,variant:"destructive"})})})}])}]);';
/** A real line of the client portal's `static/chunks/0omk92v86yhzb.js`, inside a factory of its own. */
const PARSE_BODY =
  '(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,40209,(e,t,r)=>{"use strict";for(var t=e.split(","),n=0;n<t.length;n++)if(!isNaN(parseInt(t[n],10))){var i=parseInt(t[n],10);r(i>=0&&i<=59,"seconds part must be between 0 and 59")}}]);';
/** A real line of the admin portal's `static/chunks/1t12aqj1hl2sg.js`, inside a factory of its own. */
const ERROR_BODY =
  '(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,95474,(e,n,t)=>{"use strict";if(":"===n&&void 0!==(R=c.get(this)))return n.set(R+":"+e,v),"$T";throw Error(u(469))}]);';
/** The admin portal's stylesheet start, which names a font file. */
const STYLESHEET =
  '@font-face{font-family:GeistSans;src:url(../media/Geist_Variable-s.p.38tal-0yzr82m.woff2)format("woff2");font-display:swap;font-weight:100 900}';
const SSG_MANIFEST =
  'self.__SSG_MANIFEST=new Set(["\\u002F[locale]\\u002Flogin","\\u002F[locale]\\u002Freset-password"]);self.__SSG_MANIFEST_CB&&self.__SSG_MANIFEST_CB()';
/** The start of a WOFF2 file: its signature and bytes no text decoder accepts. */
const FONT = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0xff, 0xfe, 0x80]);

/** Replaces each `from` of a text by its `to`, every occurrence. */
const rename = (text: string, pairs: readonly (readonly [string, string])[]): string =>
  pairs.reduce((renamed, [from, to]) => renamed.split(from).join(to), text);

type FileContent = string | Buffer;
type PortalFiles = Readonly<Record<string, FileContent>>;

interface Figure {
  readonly name: string;
  readonly size: number;
}

interface RecordSpec {
  readonly commit: string;
  readonly tree: string;
  readonly buildIds: { readonly admin: string; readonly client: string };
  readonly files: { readonly admin: PortalFiles; readonly client: PortalFiles };
  readonly sizeLimit: readonly Figure[];
}

const makeFigures = (admin = 855_154, client = 1_398_068): Figure[] => [
  { name: ADMIN_CHECK, size: admin },
  { name: CLIENT_CHECK, size: client },
];

const makeAdminFiles = (buildId = ADMIN_ID): PortalFiles => ({
  "chunks/2m5aifznu-bir.js": chunk(ADMIN_BODY),
  "chunks/1mad4u215u-wb.css": STYLESHEET,
  "media/Geist_Variable-s.p.38tal-0yzr82m.woff2": FONT,
  [`${buildId}/_ssgManifest.js`]: SSG_MANIFEST,
});

const makeClientFiles = (buildId = CLIENT_ID): PortalFiles => ({
  "chunks/3h8w9xmvzmdsx.js": chunk(CLIENT_BODY),
  [`${buildId}/_ssgManifest.js`]: SSG_MANIFEST,
});

const makeRecordSpec = (overrides: Partial<RecordSpec> = {}): RecordSpec => ({
  commit: BASE_COMMIT,
  tree: TREE,
  buildIds: { admin: ADMIN_ID, client: CLIENT_ID },
  files: { admin: makeAdminFiles(), client: makeClientFiles() },
  sizeLimit: makeFigures(),
  ...overrides,
});

/** The metadata `--record` writes for a record of `spec`. */
const metaOf = (spec: RecordSpec): Record<string, unknown> => ({
  version: 1,
  commit: spec.commit,
  tree: spec.tree,
  portals: {
    admin: { files: Object.keys(spec.files.admin).length, buildId: spec.buildIds.admin },
    client: { files: Object.keys(spec.files.client).length, buildId: spec.buildIds.client },
  },
  sizeLimit: spec.sizeLimit,
});

let scratch = "";
let tree = "";
let bin = "";
let home = "";
let callsLog = "";

/** Writes a file and the directories above it. */
const put = (file: string, content: FileContent): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
};

/**
 * Writes a record as `--record` leaves it: each portal's files under its name, then `meta.json`,
 * its text the one `metaOf` gives unless `meta` replaces it.
 */
const writeRecord = (name: string, spec: RecordSpec, meta?: string): string => {
  const directory = path.join(scratch, name);
  for (const portal of ["admin", "client"] as const) {
    for (const [file, content] of Object.entries(spec.files[portal])) {
      put(path.join(directory, portal, file), content);
    }
  }
  put(path.join(directory, "meta.json"), meta ?? `${JSON.stringify(metaOf(spec), null, 2)}\n`);
  return directory;
};

interface Run {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

const compare = (...args: readonly string[]): Run => {
  const result = spawnSync(process.execPath, [COMMAND, ...args], {
    cwd: scratch,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "" },
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
};

const lines = (...texts: readonly string[]): string => texts.map((text) => `${text}\n`).join("");

const header = (base: string, tip: string, baseCommit = BASE_COMMIT, tipCommit = TIP_COMMIT) => [
  `${PREFIX}base ${baseCommit} in ${base}`,
  `${PREFIX}tip ${tipCommit} in ${tip}`,
];

interface Counts {
  readonly identical: number;
  readonly identifiers?: number;
  readonly changed?: number;
  readonly added?: number;
  readonly removed?: number;
}

const summary = (portal: string, counts: Counts): string =>
  `${portal}\t${String(counts.identical)} identical, ${String(counts.identifiers ?? 0)} identifiers only, ${String(counts.changed ?? 0)} changed, ${String(counts.added ?? 0)} added, ${String(counts.removed ?? 0)} removed`;

const figureLine = (name: string, base: number, tip: number): string => {
  const difference = tip - base;
  const signed = difference > 0 ? `+${String(difference)}` : String(difference);
  return `size-limit\t${name}\t${String(base)} -> ${String(tip)} bytes (${signed})`;
};

const SAME_FIGURES = [
  figureLine(ADMIN_CHECK, 855_154, 855_154),
  figureLine(CLIENT_CHECK, 1_398_068, 1_398_068),
];
const IDENTICAL = `${PREFIX}identical: every file of both portals and every size-limit figure`;

const different = (counts: Omit<Counts, "identical">, figures = 0): string =>
  `${PREFIX}different: ${String(counts.identifiers ?? 0)} identifiers only, ${String(counts.changed ?? 0)} changed, ${String(counts.added ?? 0)} added, ${String(counts.removed ?? 0)} removed, ${String(figures)} size-limit figures`;

const sized = (file: string, content: FileContent): string =>
  `${file} (${String(Buffer.byteLength(content))} bytes)`;

const pair = (
  portal: string,
  kind: string,
  [baseFile, baseContent]: readonly [string, FileContent],
  [tipFile, tipContent]: readonly [string, FileContent]
): string => `${portal}\t${kind}\t${sized(baseFile, baseContent)} -> ${sized(tipFile, tipContent)}`;

/** The scratch records of a base and a tip whose admin files are `base` and `tip`. */
const adminPair = (base: PortalFiles, tip: PortalFiles): readonly [string, string] => [
  writeRecord("base", makeRecordSpec({ files: { admin: base, client: makeClientFiles() } })),
  writeRecord(
    "tip",
    makeRecordSpec({ commit: TIP_COMMIT, files: { admin: tip, client: makeClientFiles() } })
  ),
];

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "portal-build-compare-")));
  tree = path.join(scratch, "tree");
  bin = path.join(scratch, "bin");
  home = path.join(scratch, "home");
  callsLog = path.join(scratch, "calls.log");
  mkdirSync(tree);
  mkdirSync(bin);
  mkdirSync(home);
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("--compare: the classes of a file and the exit code", () => {
  it("exits 0 when every file of both portals has the same path and bytes and every figure is equal", () => {
    const base = writeRecord("base", makeRecordSpec());
    const tip = writeRecord("tip", makeRecordSpec({ commit: TIP_COMMIT }));

    const result = compare("--compare", base, tip);

    expect(result).toStrictEqual({
      status: 0,
      stdout: lines(
        ...header(base, tip),
        summary("admin", { identical: 4 }),
        summary("client", { identical: 2 }),
        ...SAME_FIGURES,
        IDENTICAL
      ),
      stderr: "",
    });
  });

  it("reads the directory each record names after its own build id as one directory", () => {
    const base = writeRecord(
      "base",
      makeRecordSpec({
        buildIds: { admin: "AdminBuildBase", client: "ClientBuildBase" },
        files: {
          admin: makeAdminFiles("AdminBuildBase"),
          client: makeClientFiles("ClientBuildBase"),
        },
      })
    );
    const tip = writeRecord(
      "tip",
      makeRecordSpec({
        commit: TIP_COMMIT,
        buildIds: { admin: "AdminBuildTip", client: "ClientBuildTip" },
        files: {
          admin: makeAdminFiles("AdminBuildTip"),
          client: makeClientFiles("ClientBuildTip"),
        },
      })
    );

    const result = compare("--compare", base, tip);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      lines(
        ...header(base, tip),
        "admin\tbuild id directory\tAdminBuildBase -> AdminBuildTip",
        summary("admin", { identical: 4 }),
        "client\tbuild id directory\tClientBuildBase -> ClientBuildTip",
        summary("client", { identical: 2 }),
        ...SAME_FIGURES,
        IDENTICAL
      )
    );
  });

  it("exits 1 and names, with its length, a file the tip adds and a file it removes", () => {
    const added: readonly [string, string] = ["chunks/0x1y2z3a4b5c6.js", chunk(CLIENT_BODY)];
    const [base, tip] = adminPair(
      makeAdminFiles(),
      Object.fromEntries([
        ...Object.entries(makeAdminFiles()).filter(([file]) => file !== "chunks/1mad4u215u-wb.css"),
        added,
      ])
    );

    const result = compare("--compare", base, tip);

    expect(result).toStrictEqual({
      status: 1,
      stdout: lines(
        ...header(base, tip),
        `admin\tadded\t${sized(...added)}`,
        `admin\tremoved\t${sized("chunks/1mad4u215u-wb.css", STYLESHEET)}`,
        summary("admin", { identical: 3, added: 1, removed: 1 }),
        summary("client", { identical: 2 }),
        ...SAME_FIGURES,
        different({ added: 1, removed: 1 })
      ),
      stderr: "",
    });
  });

  it("exits 1 and calls a file changed, with both names and lengths, when a string literal changes", () => {
    const changed = chunk(ADMIN_BODY.replace('"security"', '"securitx"'));
    const [base, tip] = adminPair(makeAdminFiles(), {
      ...makeAdminFiles(),
      "chunks/2m5aifznu-bir.js": changed,
    });

    const result = compare("--compare", base, tip);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      lines(
        ...header(base, tip),
        pair(
          "admin",
          "changed",
          ["chunks/2m5aifznu-bir.js", chunk(ADMIN_BODY)],
          ["chunks/2m5aifznu-bir.js", changed]
        ),
        summary("admin", { identical: 3, changed: 1 }),
        summary("client", { identical: 2 }),
        ...SAME_FIGURES,
        different({ changed: 1 })
      )
    );
  });

  it("calls a file the tip empties changed", () => {
    const [base, tip] = adminPair(makeAdminFiles(), {
      ...makeAdminFiles(),
      "chunks/2m5aifznu-bir.js": "",
    });

    const result = compare("--compare", base, tip);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      `${pair("admin", "changed", ["chunks/2m5aifznu-bir.js", chunk(ADMIN_BODY)], ["chunks/2m5aifznu-bir.js", ""])}\n`
    );
  });

  it("calls two files that swap their contents changed, each by its own path", () => {
    const first = chunk(ADMIN_BODY);
    const second = chunk(CLIENT_BODY);
    const [base, tip] = adminPair(
      { "chunks/a1.js": first, "chunks/b2.js": second },
      { "chunks/a1.js": second, "chunks/b2.js": first }
    );

    const result = compare("--compare", base, tip);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      lines(
        pair("admin", "changed", ["chunks/a1.js", first], ["chunks/a1.js", second]),
        pair("admin", "changed", ["chunks/b2.js", second], ["chunks/b2.js", first]),
        summary("admin", { identical: 0, changed: 2 })
      )
    );
  });

  it("exits 1 and prints both figures of each check with their difference when only a figure moves", () => {
    const base = writeRecord("base", makeRecordSpec());
    const tip = writeRecord(
      "tip",
      makeRecordSpec({ commit: TIP_COMMIT, sizeLimit: makeFigures(854_842, 1_398_068) })
    );

    const result = compare("--compare", base, tip);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      lines(
        ...header(base, tip),
        summary("admin", { identical: 4 }),
        summary("client", { identical: 2 }),
        figureLine(ADMIN_CHECK, 855_154, 854_842),
        figureLine(CLIENT_CHECK, 1_398_068, 1_398_068),
        different({}, 1)
      )
    );
  });

  it("exits 1 and prints absent for a check only one record holds, on whichever side it is missing", () => {
    const added = { name: "admin · a check the tip adds", size: 12_345 };
    const base = writeRecord("base", makeRecordSpec());
    const tip = writeRecord(
      "tip",
      makeRecordSpec({ commit: TIP_COMMIT, sizeLimit: [...makeFigures().slice(0, 1), added] })
    );

    const result = compare("--compare", base, tip);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      lines(
        ...header(base, tip),
        summary("admin", { identical: 4 }),
        summary("client", { identical: 2 }),
        figureLine(ADMIN_CHECK, 855_154, 855_154),
        `size-limit\t${CLIENT_CHECK}\t1398068 -> absent`,
        `size-limit\t${added.name}\tabsent -> 12345`,
        different({}, 2)
      )
    );
  });
});

describe("--compare: the mask of identifiers", () => {
  it("calls files identifiers only when their debug id, module ids and the names of emitted files are all that differ", () => {
    const ids: readonly (readonly [string, string])[] = [
      ["59395", "61001"],
      ["49449", "61002"],
      ["27129", "61003"],
      ["39889", "61004"],
      ["18832", "61005"],
      ["16520", "61006"],
      ["4702", "61007"],
      ["93637", "62001"],
      ["52254", "62002"],
    ];
    const baseAdmin = chunk(TWO_FACTORIES);
    const tipAdmin = chunk(rename(TWO_FACTORIES, ids), OTHER_DEBUG_ID);
    const baseLoader = chunk(loaderBody("3g35kfbqmr-yt.js", "2iing6jckz--a.js"));
    const tipLoader = chunk(
      rename(loaderBody("1ccccccccccc.js", "1ddddddddddd.js"), ids),
      OTHER_DEBUG_ID
    );
    const baseLibrary = chunk(turbopack(DECLARING));
    const tipLibrary = chunk(turbopack(rename(DECLARING, ids)), OTHER_DEBUG_ID);
    const [base, tip] = adminPair(
      {
        "chunks/2m5aifznu-bir.js": baseAdmin,
        "chunks/357uovnyq5l4b.js": baseLoader,
        "chunks/3g35kfbqmr-yt.js": "first",
        "chunks/2iing6jckz--a.js": "second",
        "chunks/library.js": baseLibrary,
      },
      {
        "chunks/1aaaaaaaaaaa.js": tipAdmin,
        "chunks/1bbbbbbbbbbb.js": tipLoader,
        "chunks/1ccccccccccc.js": "first",
        "chunks/1ddddddddddd.js": "second",
        "chunks/library.js": tipLibrary,
      }
    );

    const result = compare("--compare", base, tip);

    expect(result).toStrictEqual({
      status: 1,
      stdout: lines(
        ...header(base, tip),
        pair(
          "admin",
          "identifiers only",
          ["chunks/2iing6jckz--a.js", "second"],
          ["chunks/1ddddddddddd.js", "second"]
        ),
        pair(
          "admin",
          "identifiers only",
          ["chunks/2m5aifznu-bir.js", baseAdmin],
          ["chunks/1aaaaaaaaaaa.js", tipAdmin]
        ),
        pair(
          "admin",
          "identifiers only",
          ["chunks/357uovnyq5l4b.js", baseLoader],
          ["chunks/1bbbbbbbbbbb.js", tipLoader]
        ),
        pair(
          "admin",
          "identifiers only",
          ["chunks/3g35kfbqmr-yt.js", "first"],
          ["chunks/1ccccccccccc.js", "first"]
        ),
        pair(
          "admin",
          "identifiers only",
          ["chunks/library.js", baseLibrary],
          ["chunks/library.js", tipLibrary]
        ),
        summary("admin", { identical: 0, identifiers: 5 }),
        summary("client", { identical: 2 }),
        ...SAME_FIGURES,
        different({ identifiers: 5 })
      ),
      stderr: "",
    });
  });

  it("calls a file identifiers only when a stylesheet names a renamed font file", () => {
    const tipFont = "media/Geist_Variable-s.p.0zzzzzzzzzzzz.woff2";
    const tipStylesheet = STYLESHEET.replace("38tal-0yzr82m", "0zzzzzzzzzzzz");
    const [base, tip] = adminPair(
      {
        "chunks/1mad4u215u-wb.css": STYLESHEET,
        "media/Geist_Variable-s.p.38tal-0yzr82m.woff2": FONT,
      },
      { "chunks/1mad4u215u-wb.css": tipStylesheet, [tipFont]: FONT }
    );

    const result = compare("--compare", base, tip);

    expect(result.stdout).toContain(
      lines(
        pair(
          "admin",
          "identifiers only",
          ["chunks/1mad4u215u-wb.css", STYLESHEET],
          ["chunks/1mad4u215u-wb.css", tipStylesheet]
        ),
        pair(
          "admin",
          "identifiers only",
          ["media/Geist_Variable-s.p.38tal-0yzr82m.woff2", FONT],
          [tipFont, FONT]
        ),
        summary("admin", { identical: 0, identifiers: 2 })
      )
    );
  });

  it.each([
    [
      "a string literal",
      chunk(ADMIN_DECLARED),
      chunk(ADMIN_DECLARED.replace('"rbac.title"', '"rbac.titles"')),
    ],
    [
      "a number a factory passes to a call before a function",
      chunk(
        turbopack(
          `59395,t=>{"use strict";var a=t.i(49449);a.animate({o:1},500,e=>{e()})},${DECLARING}`
        )
      ),
      chunk(
        turbopack(
          `59395,t=>{"use strict";var a=t.i(49449);a.animate({o:1},5000,e=>{e()})},${DECLARING}`
        )
      ),
    ],
    [
      "a number a method of the same name as the runtime's receives",
      chunk(turbopack(`59395,t=>{"use strict";var a=t.i(49449),c=a.rgb();c.r(255)},${DECLARING}`)),
      chunk(turbopack(`59395,t=>{"use strict";var a=t.i(49449),c=a.rgb();c.r(128)},${DECLARING}`)),
    ],
    [
      "a number the runtime's require receives that no factory declares",
      chunk(turbopack(`59395,t=>{"use strict";t.r(255)},${DECLARING}`)),
      chunk(turbopack(`59395,t=>{"use strict";t.r(128)},${DECLARING}`)),
    ],
    [
      "a number in the shape of an export's module id, which names no module of the file, at each place it stands",
      chunk(PARSE_BODY),
      chunk(PARSE_BODY.replaceAll("parseInt(t[n],10)", "parseInt(t[n],16)")),
    ],
    [
      "a number a call that is not the runtime's receives",
      chunk(ERROR_BODY),
      chunk(ERROR_BODY.replace("u(469)", "u(470)")),
    ],
    ["an operator", chunk(PARSE_BODY), chunk(PARSE_BODY.replace("i>=0&&", "i>0&&"))],
    [
      "a one-letter name the minifier chose",
      chunk(ADMIN_DECLARED),
      chunk(
        ADMIN_DECLARED.replace("var e=t.i(49449)", "var n=t.i(49449)").replaceAll("(0,e.", "(0,n.")
      ),
    ],
    [
      "two module ids the base keeps apart and the tip merges into one",
      chunk(ADMIN_DECLARED),
      chunk(
        rename(ADMIN_DECLARED, [
          ["49449", "61002"],
          ["27129", "61002"],
        ])
      ),
    ],
    [
      "a debug id the prologue and the closing comment no longer share",
      chunk(ADMIN_DECLARED),
      chunk(ADMIN_DECLARED).replace(`//# debugId=${DEBUG_ID}`, `//# debugId=${THIRD_DEBUG_ID}`),
    ],
  ])(
    "calls a file changed when %s differs, even with every identifier renamed too",
    (_, before, after) => {
      const renamed = rename(after, [
        [DEBUG_ID, OTHER_DEBUG_ID],
        ["59395", "61001"],
      ]);
      const [base, tip] = adminPair(
        { "chunks/2m5aifznu-bir.js": before },
        { "chunks/2m5aifznu-bir.js": renamed }
      );

      const result = compare("--compare", base, tip);

      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        `${pair("admin", "changed", ["chunks/2m5aifznu-bir.js", before], ["chunks/2m5aifznu-bir.js", renamed])}\n`
      );
    }
  );

  it.each([
    [
      "swaps two imports",
      ADMIN_BODY.replace("e=t.i(49449),i=t.i(27129)", "e=t.i(27129),i=t.i(49449)"),
    ],
    ["imports another module", ADMIN_BODY.replace("e=t.i(49449)", "e=t.i(27129)")],
  ])(
    "calls a script changed when it %s of modules a third file declares in both records",
    (_, after) => {
      const library = { "chunks/library.js": chunk(turbopack(DECLARING)) };
      const [base, tip] = adminPair(
        { "chunks/2m5aifznu-bir.js": chunk(ADMIN_BODY), ...library },
        { "chunks/2m5aifznu-bir.js": chunk(after), ...library }
      );

      const result = compare("--compare", base, tip);

      expect(result.stdout).toContain(
        lines(
          pair(
            "admin",
            "changed",
            ["chunks/2m5aifznu-bir.js", chunk(ADMIN_BODY)],
            ["chunks/2m5aifznu-bir.js", chunk(after)]
          ),
          summary("admin", { identical: 1, changed: 1 })
        )
      );
    }
  );

  it.each([
    ["loads another chunk", ["aaaa.js"], ["bbbb.js"]],
    ["swaps the order of two chunks it loads", ["aaaa.js", "bbbb.js"], ["bbbb.js", "aaaa.js"]],
  ])("calls a script changed when it %s that both records hold unchanged", (_, before, after) => {
    const loads = (names: readonly string[]): string =>
      chunk(
        turbopack(
          `59395,s=>{s.v(t=>Promise.all([${names.map((name) => `"static/chunks/${name}"`).join(",")}].map(t=>s.l(t))).then(()=>t(52254)))},${DECLARING}`
        )
      );
    const held = { "chunks/aaaa.js": "first", "chunks/bbbb.js": "second" };
    const [base, tip] = adminPair(
      { "chunks/main.js": loads(before), ...held },
      { "chunks/main.js": loads(after), ...held }
    );

    const result = compare("--compare", base, tip);

    expect(result.stdout).toContain(
      lines(
        pair(
          "admin",
          "changed",
          ["chunks/main.js", loads(before)],
          ["chunks/main.js", loads(after)]
        ),
        summary("admin", { identical: 2, changed: 1 })
      )
    );
  });

  it.each([
    ["given to a method of another object", "var c=t.i(70001);c.r(70002)"],
    [
      "given to the runtime's method of a parameter that hides the factory's",
      "[1].map(t=>t.i(70002))",
    ],
    ["given to a function that is no loader's resolve", "f(70002)"],
    ["in a script the parser reads with an error", "t.i(70002);var a=;"],
  ])(
    "calls a file changed when a declared id it renames stands where the runtime names no module: %s",
    (_, code) => {
      const body = `59395,t=>{"use strict";${code}},70001,e=>{"use strict"},70002,e=>{"use strict"}`;
      const before = chunk(turbopack(body));
      const after = chunk(
        turbopack(
          rename(body, [
            ["70001", "80001"],
            ["70002", "80002"],
          ])
        )
      );
      const [base, tip] = adminPair({ "chunks/main.js": before }, { "chunks/main.js": after });

      const result = compare("--compare", base, tip);

      expect(result.stdout).toContain(
        `${pair("admin", "changed", ["chunks/main.js", before], ["chunks/main.js", after])}\n`
      );
    }
  );

  it.each([
    ["identifiers only", "the runtime chunk names in `runtimeModuleIds`", "runtimeModuleIds", true],
    ["changed", "another property of the runtime chunk holds", "moduleCounts", true],
    ["changed", "the runtime chunk names and no chunk declares", "runtimeModuleIds", false],
  ])("calls a file %s when the renamed number is one %s", (kind, _, property, declared) => {
    const runtime = (id: string): string =>
      chunk(turbopack(`{otherChunks:["static/chunks/shared.js"],${property}:[${id}]}`));
    const library = (id: string): string =>
      chunk(turbopack(`${declared ? id : "59395"},e=>{"use strict"}`));
    const [base, tip] = adminPair(
      { "chunks/main.js": runtime("70001"), "chunks/library.js": library("70001") },
      { "chunks/main.js": runtime("80001"), "chunks/library.js": library("80001") }
    );

    const result = compare("--compare", base, tip);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      `${pair("admin", kind, ["chunks/main.js", runtime("70001")], ["chunks/main.js", runtime("80001")])}\n`
    );
  });

  it("calls each file changed when two files rename one module id of the base to two of the tip", () => {
    const importing = (id: string): string =>
      chunk(turbopack(`59395,t=>{"use strict";t.i(${id})}`));
    const [base, tip] = adminPair(
      {
        "chunks/one.js": importing("70001"),
        "chunks/two.js": importing("70001"),
        "chunks/library.js": chunk(turbopack('70001,e=>{"use strict"}')),
      },
      {
        "chunks/one.js": importing("80001"),
        "chunks/two.js": importing("80002"),
        "chunks/library.js": chunk(turbopack('80001,e=>{"use strict"},80002,e=>{"use strict"}')),
      }
    );

    const result = compare("--compare", base, tip);

    expect(result.stdout).toContain(
      lines(
        pair(
          "admin",
          "changed",
          ["chunks/one.js", importing("70001")],
          ["chunks/one.js", importing("80001")]
        ),
        pair(
          "admin",
          "changed",
          ["chunks/two.js", importing("70001")],
          ["chunks/two.js", importing("80002")]
        ),
        summary("admin", { identical: 0, changed: 3 })
      )
    );
  });

  it("reads the name of an emitted file only where the name ends", () => {
    const fetching = (name: string): string =>
      chunk(turbopack(`59395,t=>{"use strict";fetch("/static/chunks/${name}")}`));
    const [base, tip] = adminPair(
      { "chunks/main.js": fetching("aaaa.json"), "chunks/aaaa.js": "first" },
      { "chunks/main.js": fetching("cccc.json"), "chunks/cccc.js": "first" }
    );

    const result = compare("--compare", base, tip);

    expect(result.stdout).toContain(
      lines(
        pair("admin", "identifiers only", ["chunks/aaaa.js", "first"], ["chunks/cccc.js", "first"]),
        pair(
          "admin",
          "changed",
          ["chunks/main.js", fetching("aaaa.json")],
          ["chunks/main.js", fetching("cccc.json")]
        ),
        summary("admin", { identical: 0, identifiers: 1, changed: 1 })
      )
    );
  });

  it("names a renamed file whose content changed as removed and the new one as added", () => {
    const changed = chunk(ADMIN_BODY.replace('"security"', '"securitx"'));
    const [base, tip] = adminPair(
      { "chunks/2m5aifznu-bir.js": chunk(ADMIN_BODY) },
      { "chunks/3n6bjgaov-cjs.js": changed }
    );

    const result = compare("--compare", base, tip);

    expect(result.stdout).toContain(
      lines(
        `admin\tadded\t${sized("chunks/3n6bjgaov-cjs.js", changed)}`,
        `admin\tremoved\t${sized("chunks/2m5aifznu-bir.js", chunk(ADMIN_BODY))}`,
        summary("admin", { identical: 0, added: 1, removed: 1 })
      )
    );
  });

  it.each([
    ["identifiers only", "is the commit of its own record", TIP_COMMIT, "chunks/2wq2nd--pdgah.js"],
    ["changed", "is not the commit of its own record", "3".repeat(40), "chunks/0mdqsro3zgjba.js"],
  ])(
    "calls a script %s when its Sentry release %s, the record's commit masked there alone",
    (kind, _, release, tipFile) => {
      const options = (commit: string, debugId: string): string =>
        chunk(
          turbopack(
            `70001,e=>{"use strict";let n={...a,release:"${commit}",...e};e.s(["options",0,n],70001)}`
          ),
          debugId
        );
      const before = options(BASE_COMMIT, DEBUG_ID);
      const after = options(release, OTHER_DEBUG_ID);
      const [base, tip] = adminPair({ "chunks/0mdqsro3zgjba.js": before }, { [tipFile]: after });

      const result = compare("--compare", base, tip);

      expect(result.stdout).toContain(
        `${pair("admin", kind, ["chunks/0mdqsro3zgjba.js", before], [tipFile, after])}\n`
      );
    }
  );

  it("compares by bytes alone a file of an extension it does not mask, or a script that is not UTF-8", () => {
    const odd = `${sentryPrologue(DEBUG_ID)}\n`;
    const invalid = Buffer.concat([Buffer.from(chunk(ADMIN_BODY)), Buffer.from([0xff])]);
    const invalidTip = Buffer.concat([
      Buffer.from(chunk(ADMIN_BODY, OTHER_DEBUG_ID)),
      Buffer.from([0xff]),
    ]);
    const [base, tip] = adminPair(
      { "chunks/odd.xyz": odd, "chunks/raw.js": invalid },
      { "chunks/odd.xyz": `${sentryPrologue(OTHER_DEBUG_ID)}\n`, "chunks/raw.js": invalidTip }
    );

    const result = compare("--compare", base, tip);

    expect(result.stdout).toContain(
      lines(
        pair(
          "admin",
          "changed",
          ["chunks/odd.xyz", odd],
          ["chunks/odd.xyz", `${sentryPrologue(OTHER_DEBUG_ID)}\n`]
        ),
        pair("admin", "changed", ["chunks/raw.js", invalid], ["chunks/raw.js", invalidTip]),
        summary("admin", { identical: 0, changed: 2 })
      )
    );
  });
});

describe("--compare: what it refuses", () => {
  it("refuses with 2 two records made at two paths of the tree", () => {
    const base = writeRecord("base", makeRecordSpec());
    const tip = writeRecord(
      "tip",
      makeRecordSpec({ commit: TIP_COMMIT, tree: "/work/other-worktree" })
    );

    const result = compare("--compare", base, tip);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines(
        `${PREFIX}the records were made at two paths, ${TREE} and /work/other-worktree: a build embeds values that depend on where its tree lives`
      ),
    });
  });

  it("refuses with 2 the same record given twice, under any spelling", () => {
    const base = writeRecord("base", makeRecordSpec());

    const result = compare("--compare", base, `${scratch}/./tip/../base`);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines(`${PREFIX}the same record is given twice: ${base}`),
    });
  });

  it.each([
    [
      "no meta.json, as a build that failed half way leaves it",
      null,
      "holds no meta.json: its build did not finish",
    ],
    ["a meta.json that is not JSON", "{", "meta.json is not a record's: it is not JSON"],
    [
      "a meta.json of another version",
      JSON.stringify({ ...metaOf(makeRecordSpec()), version: 2 }),
      "meta.json is not a record's: its version is not 1",
    ],
    [
      "a meta.json with no client portal",
      JSON.stringify({
        ...metaOf(makeRecordSpec()),
        portals: { admin: { files: 4, buildId: ADMIN_ID } },
      }),
      "meta.json is not a record's: client has no file count and build id",
    ],
    [
      "a meta.json of zero files",
      JSON.stringify({
        ...metaOf(makeRecordSpec()),
        portals: {
          admin: { files: 0, buildId: ADMIN_ID },
          client: { files: 2, buildId: CLIENT_ID },
        },
      }),
      "meta.json is not a record's: admin has no file count and build id",
    ],
    [
      "a meta.json with no size-limit figure",
      JSON.stringify({ ...metaOf(makeRecordSpec()), sizeLimit: [] }),
      "meta.json is not a record's: it holds no size-limit figure",
    ],
  ])("refuses with 2 a record with %s", (_, meta, reason) => {
    const good = writeRecord("tip", makeRecordSpec({ commit: TIP_COMMIT }));
    const broken = writeRecord("base", makeRecordSpec(), meta ?? "");
    if (meta === null) rmSync(path.join(broken, "meta.json"));

    const result = compare("--compare", broken, good);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines(`${PREFIX}${broken}${reason.startsWith("meta.json") ? "/" : " "}${reason}`),
    });
  });

  it.each([
    [
      "a portal missing",
      (record: string) => rmSync(path.join(record, "client"), { recursive: true }),
      "client is not a directory",
    ],
    [
      "a file fewer than its meta.json counts",
      (record: string) => rmSync(path.join(record, "client", "chunks", "3h8w9xmvzmdsx.js")),
      "client: its meta.json counts 2 files and the directory holds 1",
    ],
  ])("refuses with 2 a record with %s", (_, damage, reason) => {
    const base = writeRecord("base", makeRecordSpec());
    const tip = writeRecord("tip", makeRecordSpec({ commit: TIP_COMMIT }));
    damage(tip);

    const result = compare("--compare", base, tip);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines(`${PREFIX}${tip}/${reason}`),
    });
  });

  it("refuses with 2 a record that holds a symbolic link", () => {
    const base = writeRecord("base", makeRecordSpec());
    const tip = writeRecord(
      "tip",
      makeRecordSpec({
        commit: TIP_COMMIT,
        files: {
          admin: makeAdminFiles(),
          client: { "chunks/3h8w9xmvzmdsx.js": chunk(CLIENT_BODY) },
        },
      })
    );
    symlinkSync(
      path.join(base, "client", `${CLIENT_ID}/_ssgManifest.js`),
      path.join(tip, "client", "chunks", "link.js")
    );

    const result = compare("--compare", base, tip);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines(`${PREFIX}${tip}/client/chunks/link.js is not a regular file`),
    });
  });

  it.each([
    [[], "a mode is required"],
    [["--bogus"], "unknown flag: --bogus"],
    [["--record"], "--record takes one directory"],
    [["--record", "/a", "/b"], "--record takes one directory"],
    [["--compare", "/a"], "--compare takes two record directories"],
    [["--compare", "/a", "/b", "/c"], "--compare takes two record directories"],
    [["--compare", "", "/b"], "--compare takes two record directories"],
  ])("refuses with 2 and prints the usage, which gives the order, for %j", (args, problem) => {
    const result = compare(...args);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines(`${PREFIX}${problem}`, ...USAGE),
    });
  });
});

/** The command and the four variables of the build step of the `size-limit` job of audit.yml. */
interface CiBuild {
  readonly build: readonly string[];
  readonly sizeLimit: readonly string[];
  readonly variables: Readonly<Record<string, string>>;
}

const scalarsOf = (mapping: Mapping, where: string): Record<string, string> =>
  Object.fromEntries(
    [...mapping.keys()].map((key) => [key, scalarOf(mapping, key) ?? `${where}: ${key} is empty`])
  );

const ciBuild = (): CiBuild => {
  const top = readMapping(readFileSync(path.join(REPO_ROOT, AUDIT), "utf8").split("\n"), AUDIT);
  const jobs = readMapping(collectionOf(top, "jobs"), `${AUDIT} > jobs`);
  const entry = jobs.get("size-limit");
  if (entry === undefined) throw new Error(`${AUDIT}: no job "size-limit"`);
  const job = readMapping(entry.body, entry.where);
  const steps = readSequence(collectionOf(job, "steps"), `${entry.where} > steps`).map(
    (step, index) => readMapping(step, `${entry.where} > steps[${String(index)}]`)
  );
  const step = (name: string): Mapping => {
    const found = steps.find((candidate) => scalarOf(candidate, "name") === name);
    if (found === undefined) throw new Error(`${AUDIT}: the size-limit job has no step "${name}"`);
    return found;
  };
  const build = step("Build apps");
  const capture =
    (scalarOf(step("Capture size-limit JSON for artifact"), "run") ?? "").split(" > ")[0] ?? "";
  return {
    build: (scalarOf(build, "run") ?? "").split(" "),
    sizeLimit: capture.split(" "),
    variables: {
      ...scalarsOf(readMapping(collectionOf(job, "env"), "env"), "job env"),
      ...scalarsOf(readMapping(collectionOf(build, "env"), "env"), "step env"),
    },
  };
};

/** The output of one portal a build double writes, its build id holding `#` for the build's number. */
interface Emitted {
  readonly buildId: string | null;
  readonly files: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, string>>;
  /** What `.next/static` is instead of a directory: gone, or a link to the files it held. */
  readonly staticIs?: "missing" | "linked";
  /** The file `BUILD_ID` is a link to, instead of a file that holds the id. */
  readonly buildIdLinksTo?: string;
}

interface BuildDouble {
  readonly exit: number;
  readonly portals: Readonly<Record<string, Emitted>>;
  /** Tracked files the build rewrites, by their path from the root. */
  readonly rewrites?: Readonly<Record<string, string>>;
}

interface SizeDouble {
  readonly stdout: string;
  readonly exit: number;
}

const makeBuild = (overrides: Partial<BuildDouble> = {}): BuildDouble => ({
  exit: 0,
  portals: {
    admin: {
      buildId: "AdminBuild#",
      files: {
        "chunks/2m5aifznu-bir.js": chunk(ADMIN_BODY),
        "chunks/1mad4u215u-wb.css": STYLESHEET,
        "media/font.woff2": "wOF2",
        "AdminBuild#/_ssgManifest.js": SSG_MANIFEST,
        "chunks/notes.unknownext": "an extension nobody named",
      },
    },
    client: {
      buildId: "ClientBuild#",
      files: {
        "chunks/3h8w9xmvzmdsx.js": chunk(CLIENT_BODY),
        "ClientBuild#/_ssgManifest.js": SSG_MANIFEST,
      },
    },
  },
  ...overrides,
});

/** What `size-limit --json` printed for both portals' checks. */
const SIZE_REPORT = `${JSON.stringify(
  [
    { name: ADMIN_CHECK, passed: true, size: 855_154, sizeLimit: 1_350_000 },
    { name: CLIENT_CHECK, passed: true, size: 1_398_068, sizeLimit: 1_750_000 },
  ],
  null,
  2
)}\n`;

const makeSize = (overrides: Partial<SizeDouble> = {}): SizeDouble => ({
  stdout: SIZE_REPORT,
  exit: 0,
  ...overrides,
});

/** The file a name resolves to through the suite's own `PATH`, its links followed. */
const onPath = (name: string): string => {
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (directory === "") continue;
    const candidate = path.join(directory, name);
    if (existsSync(candidate)) return realpathSync(candidate);
  }
  throw new Error(`${name} is not on the suite's PATH`);
};
const GIT = onPath("git");

/** The environment of the suite's own git calls and of the command's: no host configuration. */
const isolatedGit = (): NodeJS.ProcessEnv => ({
  ...withoutForeignGit(process.env),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
});

const git = (...args: readonly string[]): string =>
  execFileSync("git", args, { cwd: tree, env: isolatedGit(), encoding: "utf8" });

const commitAll = (): void => {
  git("add", "--all");
  git(
    "-c",
    "user.email=portal-build-compare@example.test",
    "-c",
    "user.name=Portal build compare",
    "commit",
    "--quiet",
    "-m",
    "tree"
  );
};

/** The statement that logs a call: the program, its arguments and its environment. */
const logCall = (program: string): string =>
  `appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ program: ${JSON.stringify(program)}, args: process.argv.slice(2), env: process.env }) + "\\n");`;

/** The `pnpm` double: the build writes the output it is given, `size-limit` prints its report. */
const pnpmDouble = (build: BuildDouble, size: SizeDouble): string =>
  [
    `#!${process.execPath}`,
    'const { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");',
    'const path = require("node:path");',
    logCall("pnpm"),
    "const args = process.argv.slice(2);",
    `const build = ${JSON.stringify(build)};`,
    `const size = ${JSON.stringify(size)};`,
    `const counter = ${JSON.stringify(path.join(scratch, "builds"))};`,
    'if (args[0] === "exec" && args[1] === "turbo") {',
    '  const number = existsSync(counter) ? Number(readFileSync(counter, "utf8")) + 1 : 1;',
    "  writeFileSync(counter, String(number));",
    '  process.stdout.write("build output: " + JSON.stringify(process.env) + "\\n");',
    "  for (const [portal, emitted] of Object.entries(build.portals)) {",
    '    const next = path.join(process.cwd(), "apps", portal, ".next");',
    "    rmSync(next, { recursive: true, force: true });",
    '    mkdirSync(path.join(next, "static"), { recursive: true });',
    '    const name = (text) => text.replaceAll("#", String(number));',
    '    if (emitted.buildId !== null) writeFileSync(path.join(next, "BUILD_ID"), name(emitted.buildId));',
    "    for (const [file, text] of Object.entries(emitted.files)) {",
    '      const target = path.join(next, "static", name(file));',
    "      mkdirSync(path.dirname(target), { recursive: true });",
    "      writeFileSync(target, text);",
    "    }",
    "    for (const [file, pointee] of Object.entries(emitted.links ?? {})) {",
    '      const target = path.join(next, "static", file);',
    "      mkdirSync(path.dirname(target), { recursive: true });",
    "      symlinkSync(pointee, target);",
    "    }",
    '    if (emitted.buildIdLinksTo !== undefined) symlinkSync(emitted.buildIdLinksTo, path.join(next, "BUILD_ID"));',
    '    const emittedStatic = path.join(next, "static");',
    '    if (emitted.staticIs === "missing") rmSync(emittedStatic, { recursive: true });',
    '    if (emitted.staticIs === "linked") {',
    '      renameSync(emittedStatic, path.join(next, "elsewhere"));',
    '      symlinkSync(path.join(next, "elsewhere"), emittedStatic);',
    "    }",
    "  }",
    "  for (const [file, text] of Object.entries(build.rewrites ?? {})) writeFileSync(path.join(process.cwd(), file), text);",
    "  process.exitCode = build.exit;",
    '} else if (args[0] === "exec" && args[1] === "size-limit") {',
    "  process.stdout.write(size.stdout);",
    "  process.exitCode = size.exit;",
    "} else process.exitCode = 64;",
    "",
  ].join("\n");

/** The `git` double: it logs the call and runs the real git with it. */
const gitDouble = (): string =>
  [
    `#!${process.execPath}`,
    'const { appendFileSync } = require("node:fs");',
    'const { spawnSync } = require("node:child_process");',
    logCall("git"),
    `const ran = spawnSync(${JSON.stringify(GIT)}, process.argv.slice(2), { stdio: "inherit" });`,
    "process.exitCode = ran.status ?? 1;",
    "",
  ].join("\n");

/** A tracked file of the scratch tree that a build may rewrite. */
const TRACKED = "apps/admin/next-env.d.ts";

/**
 * Builds the scratch repository: the command and the modules it imports, a tracked file and the
 * ignore rule of the build's output, committed; the doubles alone on `PATH`.
 * @returns The commit `HEAD` names.
 */
const plant = (build: BuildDouble = makeBuild(), size: SizeDouble = makeSize()): string => {
  scriptBeside({
    repoRoot: REPO_ROOT,
    script: COMMAND,
    into: tree,
    beside: {
      ".gitignore": ".next/\n.env\n.env.*\n",
      [TRACKED]: '/// <reference types="next" />\n',
    },
  });
  symlinkSync(process.execPath, path.join(bin, "node"));
  writeFileSync(path.join(bin, "pnpm"), pnpmDouble(build, size), { mode: 0o755 });
  writeFileSync(path.join(bin, "git"), gitDouble(), { mode: 0o755 });
  git("init", "--quiet", "--initial-branch=main");
  commitAll();
  return git("rev-parse", "HEAD").trim();
};

const record = (...args: readonly string[]): Run => {
  const result = spawnSync(process.execPath, [path.join(tree, SCRIPT), ...args], {
    cwd: tree,
    encoding: "utf8",
    env: {
      PATH: bin,
      HOME: home,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      NEXT_PUBLIC_SUITE_SENTINEL: SENTINEL,
      SUITE_TOKEN: SENTINEL,
      NODE_OPTIONS: "--no-warnings",
      CI: "true",
    },
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
};

interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

const calls = (): Call[] =>
  existsSync(callsLog)
    ? readFileSync(callsLog, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Call)
    : [];

const commandsRun = (): string[] => calls().map((call) => [call.program, ...call.args].join(" "));

const STATUS = "git --no-optional-locks status --porcelain --untracked-files=all";
const HEAD = "git rev-parse --verify HEAD";

/** Every file under a directory, by its path from it, with its bytes. */
const filesUnder = (directory: string): Record<string, string> => {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    found[path.relative(directory, full)] = readFileSync(full, "utf8");
  }
  return found;
};

/** What git holds that a read must leave as it was: `HEAD`, the refs and the index's bytes. */
const gitState = (): string =>
  [
    git("rev-parse", "HEAD"),
    git("for-each-ref"),
    createHash("sha256")
      .update(readFileSync(path.join(tree, ".git", "index")))
      .digest("hex"),
  ].join("\n");

/** A target `--record` refuses: its name, what prepares and returns it, and the reason printed. */
type RefusedTarget = readonly [name: string, arrange: () => string, reason: () => string];

/** A build `--record` refuses: its name, the two doubles and the reason, given the record directory. */
type RefusedBuild = readonly [
  name: string,
  build: () => BuildDouble,
  size: SizeDouble,
  reason: (out: string) => string,
];

describe("--record", () => {
  it("builds as the size-limit job of audit.yml does, copies every file of every extension and writes meta.json last", () => {
    const head = plant();
    const ci = ciBuild();
    const out = path.join(scratch, "out", "tip-a");

    const result = record("--record", out);

    expect(result).toStrictEqual({
      status: 0,
      stdout: lines(
        `${PREFIX}recorded ${head} of ${tree} in ${out}: admin 5 files, client 2 files`
      ),
      stderr: "",
    });
    expect(ci.build[0]).toBe("pnpm");
    expect(ci.sizeLimit[0]).toBe("pnpm");
    const environment = { PATH: bin, HOME: home, ...ci.variables };
    expect(calls().filter((call) => call.program === "pnpm")).toStrictEqual([
      { program: "pnpm", args: [...ci.build.slice(1), "--force"], env: environment },
      { program: "pnpm", args: ci.sizeLimit.slice(1), env: environment },
    ]);
    expect(Object.keys(ci.variables).sort()).toStrictEqual([
      "DATABASE_URL",
      "NEXT_PUBLIC_SENTRY_DSN",
      "NEXT_TELEMETRY_DISABLED",
      "SHADOW_DATABASE_URL",
    ]);
    expect(readdirSync(out).sort()).toStrictEqual(["admin", "build.log", "client", "meta.json"]);
    expect(filesUnder(path.join(out, "admin"))).toStrictEqual({
      "chunks/2m5aifznu-bir.js": chunk(ADMIN_BODY),
      "chunks/1mad4u215u-wb.css": STYLESHEET,
      "media/font.woff2": "wOF2",
      "AdminBuild1/_ssgManifest.js": SSG_MANIFEST,
      "chunks/notes.unknownext": "an extension nobody named",
    });
    expect(filesUnder(path.join(out, "client"))).toStrictEqual({
      "chunks/3h8w9xmvzmdsx.js": chunk(CLIENT_BODY),
      "ClientBuild1/_ssgManifest.js": SSG_MANIFEST,
    });
    expect(JSON.parse(readFileSync(path.join(out, "meta.json"), "utf8"))).toStrictEqual({
      version: 1,
      commit: head,
      tree,
      portals: {
        admin: { files: 5, buildId: "AdminBuild1" },
        client: { files: 2, buildId: "ClientBuild1" },
      },
      sizeLimit: makeFigures(),
    });
    expect(readFileSync(path.join(out, "build.log"), "utf8")).toContain(
      `build output: ${JSON.stringify(environment)}\n`
    );
  });

  it("records the figures size-limit prints when it exits 1 over a threshold", () => {
    const over = JSON.stringify([
      { name: ADMIN_CHECK, passed: false, size: 1_400_000, sizeLimit: 1_350_000 },
      { name: CLIENT_CHECK, passed: true, size: 1_398_068, sizeLimit: 1_750_000 },
    ]);
    plant(makeBuild(), makeSize({ stdout: `${over}\n`, exit: 1 }));
    const out = path.join(scratch, "out", "tip-a");

    const result = record("--record", out);

    expect(result.status).toBe(0);
    const meta = JSON.parse(readFileSync(path.join(out, "meta.json"), "utf8")) as {
      sizeLimit: unknown;
    };
    expect(meta.sizeLimit).toStrictEqual(makeFigures(1_400_000, 1_398_068));
  });

  it("hands the build no value of the caller's environment but PATH and HOME, NODE_OPTIONS and CI included, so none reaches a record or its log", () => {
    plant();
    const out = path.join(scratch, "out", "tip-a");

    const result = record("--record", out);

    expect(result.status).toBe(0);
    const holding = Object.entries(filesUnder(out))
      .filter(([, text]) => text.includes(SENTINEL))
      .map(([file]) => file);
    expect(holding).toStrictEqual([]);
    expect(
      calls()
        .filter((call) => call.program === "pnpm")
        .map((call) => Object.keys(call.env).sort())
    ).toStrictEqual([
      [
        "DATABASE_URL",
        "HOME",
        "NEXT_PUBLIC_SENTRY_DSN",
        "NEXT_TELEMETRY_DISABLED",
        "PATH",
        "SHADOW_DATABASE_URL",
      ],
      [
        "DATABASE_URL",
        "HOME",
        "NEXT_PUBLIC_SENTRY_DSN",
        "NEXT_TELEMETRY_DISABLED",
        "PATH",
        "SHADOW_DATABASE_URL",
      ],
    ]);
  });

  it("moves no ref, no HEAD and no index, runs git only to read, and leaves the tree clean", () => {
    plant();
    const before = gitState();

    const result = record("--record", path.join(scratch, "out", "tip-a"));

    expect(result.status).toBe(0);
    expect(gitState()).toBe(before);
    expect(commandsRun().filter((command) => command.startsWith("git "))).toStrictEqual([
      STATUS,
      HEAD,
      STATUS,
    ]);
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("makes two records of one tree that --compare finds identical, build ids apart", () => {
    plant();
    const first = path.join(scratch, "out", "tip-a");
    const second = path.join(scratch, "out", "tip-b");
    record("--record", first);
    record("--record", second);
    const head = git("rev-parse", "HEAD").trim();

    const result = compare("--compare", first, second);

    expect(result).toStrictEqual({
      status: 0,
      stdout: lines(
        ...header(first, second, head, head),
        "admin\tbuild id directory\tAdminBuild1 -> AdminBuild2",
        summary("admin", { identical: 5 }),
        "client\tbuild id directory\tClientBuild1 -> ClientBuild2",
        summary("client", { identical: 2 }),
        ...SAME_FIGURES,
        IDENTICAL
      ),
      stderr: "",
    });
  });

  it.each<RefusedTarget>([
    [
      "a relative directory",
      () => "out/tip-a",
      () => "the record directory must be an absolute path: out/tip-a",
    ],
    [
      "a directory inside the repository",
      () => path.join(tree, "records", "tip-a"),
      () => `the record directory is inside the repository: ${path.join(tree, "records", "tip-a")}`,
    ],
    [
      "a directory that `..` leads into the repository",
      () => `${scratch}/out/../tree/records`,
      () => `the record directory is inside the repository: ${path.join(tree, "records")}`,
    ],
    [
      "a directory a symbolic link leads into the repository",
      () => {
        symlinkSync(path.join(tree, "apps"), path.join(scratch, "link"));
        return path.join(scratch, "link", "tip-a");
      },
      () => `the record directory is inside the repository: ${path.join(scratch, "link", "tip-a")}`,
    ],
    [
      "a directory that is a symbolic link",
      () => {
        mkdirSync(path.join(scratch, "empty"));
        symlinkSync(path.join(scratch, "empty"), path.join(scratch, "linked"));
        return path.join(scratch, "linked");
      },
      () => `the record directory is a symbolic link: ${path.join(scratch, "linked")}`,
    ],
    [
      "a directory that is not empty",
      () => {
        put(path.join(scratch, "out", "tip-a", "left.txt"), "a file of an earlier run");
        return path.join(scratch, "out", "tip-a");
      },
      () => `the record directory is not empty: ${path.join(scratch, "out", "tip-a")}`,
    ],
    [
      "a directory that is a file",
      () => {
        put(path.join(scratch, "out"), "a file");
        return path.join(scratch, "out");
      },
      () => `the record directory is not a directory: ${path.join(scratch, "out")}`,
    ],
    [
      "a directory it cannot read, since a file stands where its parent would be",
      () => {
        put(path.join(scratch, "out"), "a file");
        return path.join(scratch, "out", "tip-a");
      },
      () => `the record directory cannot be read: ${path.join(scratch, "out", "tip-a")}`,
    ],
    [
      "a tree with a change to a tracked file",
      () => {
        appendFileSync(path.join(tree, TRACKED), "// edited\n");
        return path.join(scratch, "out", "tip-a");
      },
      () => `the tree has uncommitted changes: " M ${TRACKED}" and 0 more`,
    ],
    [
      "a tree with an untracked file",
      () => {
        put(path.join(tree, "apps", "admin", "draft.ts"), "export {};\n");
        return path.join(scratch, "out", "tip-a");
      },
      () => 'the tree has uncommitted changes: "?? apps/admin/draft.ts" and 0 more',
    ],
    ...[
      ["admin", ".env"],
      ["client", ".env.production"],
      ["admin", ".env.local"],
      ["client", ".env.production.local"],
    ].map(([portal = "", name = ""]) => {
      const file = `apps/${portal}/${name}`;
      return [
        `a portal with the environment file ${file}, which git ignores`,
        () => {
          put(path.join(tree, file), "");
          return path.join(scratch, "out", "tip-a");
        },
        () => `${file} exists, and Next would load it into the build and the record`,
      ] as const;
    }),
  ])("refuses with 2 %s, and builds nothing", (_, arrange, reason) => {
    plant();
    const target = arrange();

    const result = record("--record", target);

    expect(result).toStrictEqual({ status: 2, stdout: "", stderr: lines(`${PREFIX}${reason()}`) });
    expect(commandsRun().filter((command) => command.startsWith("pnpm "))).toStrictEqual([]);
    expect(existsSync(path.join(tree, "records"))).toBe(false);
  });

  it.each<RefusedBuild>([
    [
      "a build that fails",
      () => makeBuild({ exit: 1 }),
      makeSize(),
      (out: string) => `the build exited 1; its output is in ${path.join(out, "build.log")}`,
    ],
    [
      "a size-limit that prints no figures",
      () => makeBuild(),
      makeSize({ stdout: '{"error":"Error: the size limit was not configured"}\n', exit: 1 }),
      (out: string) =>
        `size-limit printed no figures (exit 1); its output is in ${path.join(out, "build.log")}`,
    ],
    [
      "a build that rewrites a tracked file",
      () => makeBuild({ rewrites: { [TRACKED]: "// rewritten by the build\n" } }),
      makeSize(),
      () => `the build changed the tree: " M ${TRACKED}" and 0 more`,
    ],
    [
      "a build that emits no file for a portal",
      () =>
        makeBuild({
          portals: { ...makeBuild().portals, client: { buildId: "ClientBuild#", files: {} } },
        }),
      makeSize(),
      () => "apps/client/.next/static holds no file",
    ],
    ...[
      ["leaves no .next/static", "missing", "is missing"],
      ["leaves a .next/static that is a link", "linked", "is reached through a link"],
    ].map(
      ([what = "", staticIs = "", problem = ""]) =>
        [
          `a build that ${what}`,
          () =>
            makeBuild({
              portals: {
                ...makeBuild().portals,
                client: {
                  buildId: "ClientBuild#",
                  files: { "chunks/3h8w9xmvzmdsx.js": chunk(CLIENT_BODY) },
                  staticIs: staticIs === "linked" ? "linked" : "missing",
                },
              },
            }),
          makeSize(),
          () => `apps/client/.next/static ${problem}`,
        ] as const
    ),
    [
      "a build that writes no build id",
      () =>
        makeBuild({
          portals: {
            ...makeBuild().portals,
            client: { buildId: null, files: { "chunks/3h8w9xmvzmdsx.js": chunk(CLIENT_BODY) } },
          },
        }),
      makeSize(),
      () => "apps/client/.next/BUILD_ID does not hold a build id",
    ],
    [
      "a build whose build id is a link to a file that holds one",
      () => {
        const elsewhere = path.join(scratch, "elsewhere-id");
        writeFileSync(elsewhere, "ClientBuild1");
        return makeBuild({
          portals: {
            ...makeBuild().portals,
            client: {
              buildId: null,
              buildIdLinksTo: elsewhere,
              files: { "chunks/3h8w9xmvzmdsx.js": chunk(CLIENT_BODY) },
            },
          },
        });
      },
      makeSize(),
      () => "apps/client/.next/BUILD_ID does not hold a build id",
    ],
    [
      "a symbolic link inside .next/static",
      () =>
        makeBuild({
          portals: {
            ...makeBuild().portals,
            admin: {
              buildId: "AdminBuild#",
              files: { "chunks/2m5aifznu-bir.js": chunk(ADMIN_BODY) },
              links: { "chunks/secret.js": path.join(scratch, "secret.txt") },
            },
          },
        }),
      makeSize(),
      () => "apps/admin/.next/static/chunks/secret.js is not a regular file",
    ],
  ])(
    "refuses with 2 %s and leaves no record a later --compare accepts",
    (_, build, size, reason) => {
      writeFileSync(path.join(scratch, "secret.txt"), SENTINEL);
      plant(build(), size);
      const out = path.join(scratch, "out", "base");
      const good = writeRecord("good", makeRecordSpec({ tree }));

      const result = record("--record", out);

      expect(result).toStrictEqual({
        status: 2,
        stdout: "",
        stderr: lines(`${PREFIX}${reason(out)}`),
      });
      expect(existsSync(path.join(out, "meta.json"))).toBe(false);
      expect(
        Object.values(filesUnder(out)).filter((text) => text.includes(SENTINEL))
      ).toStrictEqual([]);
      expect(compare("--compare", out, good)).toStrictEqual({
        status: 2,
        stdout: "",
        stderr: lines(`${PREFIX}${out} holds no meta.json: its build did not finish`),
      });
    }
  );
});
