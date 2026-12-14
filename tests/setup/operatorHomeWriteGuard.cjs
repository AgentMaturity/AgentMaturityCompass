// A Vitest-only preload, also installed in direct Node children that use an explicit clean environment.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const { fileURLToPath } = require("node:url");
const { syncBuiltinESMExports } = require("node:module");

const realpath = fs.realpathSync.native;
const accountHome = () => {
  try { return os.userInfo().homedir; }
  catch (error) {
    // Some container UIDs have no passwd entry. Retain the home supplied by that environment.
    if (error.code !== "ENOENT" && error.code !== "ERR_SYSTEM_ERROR") throw error;
    return os.homedir();
  }
};
const paths = values => [...new Set(values.filter(value => value && path.isAbsolute(value)).map(value => path.resolve(value)))];
const below = (parent, child) => {
  const relative = path.relative(parent, child);
  return !relative || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
};

function makeWriteCheck(config) {
  const operator = accountHome();
  const roots = paths([operator, ...config.protectedRoots, process.env.AMC_TEST_EXTRA_PROTECTED_HOME]);
  // A scratch exception can never expose the account's actual AMC or Claude data.
  const sealed = operator ? [".amc", ".claude", ".config/amc"].map(name => path.join(operator, name)) : [];
  const project = path.join(__dirname, "../..");
  const allowed = paths([...(process.permission && !process.permission.has("fs.read", project) ? [] : [realpath(project)]),
    ...config.allowedRoots]);
  const writeReceipt = fs.writeFileSync;
  let violation;
  function assertAllowed(target) {
    if (!sealed.some(root => below(root, target)) && !roots.some(root => below(root, target)
      && !allowed.some(dir => dir !== root && below(root, dir) && below(dir, target)))) return;
    const error = Object.assign(new Error("Vitest blocked a write to the operator home: " + JSON.stringify(target)), { code: "AMC_TEST_HOME_WRITE" });
    if (!violation) {
      violation = error;
      try { writeReceipt(config.receipt, error.message + "\n", { mode: 0o600, flag: "wx" }); }
      catch (cause) { if (cause.code !== "EEXIST") throw cause; }
    }
    throw error;
  }
  return { assertAllowed, firstViolation: () => violation };
}

// Check the spelling first, before probing the filesystem. Resolve existing parents for new files,
// and follow a dangling symlink's target, which a write-open would otherwise create.
function checkPath(assertAllowed, value, links = 0) {
  if (value instanceof URL) value = fileURLToPath(value);
  if (Buffer.isBuffer(value)) value = value.toString();
  if (typeof value !== "string") return; // Existing file descriptors were checked when opened.
  const target = path.resolve(value);
  assertAllowed(target);
  let ancestor = target;
  for (;;) {
    const stat = fs.lstatSync(ancestor, { throwIfNoEntry: false });
    if (stat) {
      const rest = path.relative(ancestor, target);
      // Another process may remove the entry between the lstat and the next call (a lock file released by a concurrent
      // writer): look at the same place again instead of failing the write with the guard's own ENOENT.
      let next;
      try { next = stat.isSymbolicLink() ? fs.readlinkSync(ancestor) : realpath(ancestor); }
      catch (error) { if (error.code === "ENOENT") continue; throw error; }
      if (stat.isSymbolicLink()) {
        if (links >= 40) throw new Error("Too many symlinks in the Vitest write path");
        return checkPath(assertAllowed, path.resolve(path.dirname(ancestor), next, rest), links + 1);
      }
      assertAllowed(path.resolve(next, rest));
      return;
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return;
    ancestor = parent;
  }
}

const writeFlags = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND;
const writes = flags => typeof flags === "number" ? (flags & writeFlags) !== 0 : typeof flags === "string" && /[wa+]/.test(flags);
const destinations = { appendFile: [0], chmod: [0], chown: [0], copyFile: [1], cp: [1], createWriteStream: [0], lchmod: [0],
  lchown: [0], link: [0, 1], lutimes: [0], mkdir: [0], mkdtemp: [0], rename: [0, 1], rm: [0], rmdir: [0],
  symlink: [1], truncate: [0], unlink: [0], utimes: [0], writeFile: [0] };

function wrapFs(api, method, indexes, baseMethod, check, restorers) {
  const original = api[method];
  if (typeof original !== "function") return;
  api[method] = function (...args) {
    const flags = baseMethod === "open" ? args[1] : baseMethod === "readFile" ? args[1]?.flag : args[1]?.flags;
    if (Object.hasOwn(destinations, baseMethod) || writes(flags)) for (const index of indexes) checkPath(check, args[index]);
    return Reflect.apply(original, this, args);
  };
  restorers.push(() => { api[method] = original; });
}

// For a direct Node child, pass the file-specific preload in argv. Its sealed environment
// remains sealed, including NODE_OPTIONS, and it can report a refusal to the owning test file.
function guardChildren(preload, restorers) {
  const isNode = file => typeof file === "string" && (file === process.execPath || /^node(?:\.exe)?$/i.test(path.basename(file)));
  // A read-restricted child still needs this exact test guard. Leave its write permissions untouched.
  const guardedArgs = args => args.includes(preload) ? args : ["--require", preload,
    ...(args.includes("--permission") || args.includes("--experimental-permission") ? ["--allow-fs-read=" + __filename] : []), ...args];
  const spawn = cp.ChildProcess.prototype.spawn;
  cp.ChildProcess.prototype.spawn = function (options) {
    if (!isNode(options.file)) return spawn.call(this, options);
    return spawn.call(this, { ...options, args: [options.args[0], ...guardedArgs(options.args.slice(1))] });
  };
  restorers.push(() => { cp.ChildProcess.prototype.spawn = spawn; });
  for (const method of ["spawnSync", "execFileSync"]) {
    const original = cp[method];
    cp[method] = function (file, args, ...rest) {
      if (!isNode(file)) return Reflect.apply(original, this, arguments);
      return Array.isArray(args) ? original.call(this, file, guardedArgs(args), ...rest)
        : original.call(this, file, guardedArgs([]), args);
    };
    restorers.push(() => { cp[method] = original; });
  }
}

function install(config, preload) {
  const state = makeWriteCheck(config), restorers = [];
  for (const [method, indexes] of Object.entries({ ...destinations, open: [0], readFile: [0], createReadStream: [0] })) {
    for (const [api, name] of [[fs, method], [fs, method + "Sync"], [fs.promises, method]]) {
      wrapFs(api, name, indexes, method, state.assertAllowed, restorers);
    }
  }
  guardChildren(preload, restorers);
  syncBuiltinESMExports();
  const onExit = () => {
    const error = state.firstViolation();
    if (error) { process.stderr.write(error.message + "\n"); process.exitCode = 1; }
  };
  process.on("exit", onExit);
  return {
    restore() {
      process.off("exit", onExit);
      for (const undo of restorers.reverse()) undo();
      syncBuiltinESMExports();
    },
    assertNoHomeWrite() {
      if (state.firstViolation()) throw state.firstViolation();
      // Each child writes an explained failure before throwing, even when its caller ignores the exit.
      if (fs.existsSync(config.receipt)) throw new Error("A child attempted an operator home write during this test file. Check its exit diagnostics.");
    },
  };
}
module.exports = { install };
