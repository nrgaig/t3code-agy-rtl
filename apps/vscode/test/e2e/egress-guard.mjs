// Preload (`--import`): records and refuses every connection or name lookup that leaves the machine,
// and records the programs the process starts. Entries go to T3_EGRESS_LOG, one JSON per line.
// oxlint-disable t3code/namespace-node-imports -- the module objects themselves are patched.
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const logFile = process.env.T3_EGRESS_LOG;
const record = (entry) => {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
};

const isLoopback = (host) =>
  host === undefined ||
  host === "" ||
  /^(?:localhost|127(?:\.\d+){3}|::1?|::ffff:127(?:\.\d+){3}|0\.0\.0\.0)$/i.test(host);

const refused = (target) =>
  Object.assign(new Error(`egress refused: ${target}`), { code: "ECONNREFUSED" });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect passes its arguments on already normalised, as one array.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  let host;
  let port;
  if (typeof first === "object" && first !== null) {
    if (first.path) return connect.apply(this, args);
    ({ host, port } = first);
  } else if (typeof first === "string" && Number.isNaN(Number(first))) {
    return connect.apply(this, args);
  } else {
    port = first;
    host = typeof second === "string" ? second : undefined;
  }
  if (isLoopback(host)) return connect.apply(this, args);
  const target = `${host}:${port}`;
  record({ kind: "connect", target });
  process.nextTick(() => this.destroy(refused(target)));
  return this;
};

const udpAddress = (args) => args.findLast((value) => typeof value === "string");
for (const method of ["connect", "send"]) {
  const original = dgram.Socket.prototype[method];
  dgram.Socket.prototype[method] = function (...args) {
    // `send`'s first argument is the message, which may itself be a string.
    const address = udpAddress(method === "send" ? args.slice(1) : args);
    if (isLoopback(address)) return original.apply(this, args);
    record({ kind: "udp", target: address });
    const callback = args.findLast((value) => typeof value === "function");
    if (callback) process.nextTick(callback, refused(address));
  };
}

const lookupRefused = (hostname) =>
  Object.assign(new Error(`egress refused: lookup ${hostname}`), { code: "ENOTFOUND", hostname });
const allowedLookup = (hostname) => isLoopback(hostname) || net.isIP(hostname) !== 0;
const NAME_QUERIES = /^(?:lookup|lookupService|reverse|resolve\w*)$/;

for (const [object, promises] of [
  [dns, false],
  [dns.Resolver.prototype, false],
  [dns.promises, true],
  [dns.promises.Resolver.prototype, true],
]) {
  for (const name of Object.getOwnPropertyNames(object)) {
    const original = object[name];
    if (!NAME_QUERIES.test(name) || typeof original !== "function") continue;
    object[name] = function (hostname, ...rest) {
      if (allowedLookup(hostname) && name === "lookup")
        return original.call(this, hostname, ...rest);
      record({ kind: "dns", target: `${name} ${hostname}` });
      if (promises) return Promise.reject(lookupRefused(hostname));
      process.nextTick(rest.at(-1), lookupRefused(hostname));
    };
  }
}

// Every asynchronous spawn goes through this method; the synchronous forms do not.
const spawn = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (options) {
  record({ kind: "spawn", file: options.file, args: (options.args ?? []).slice(1) });
  return spawn.call(this, options);
};
for (const name of ["spawnSync", "execFileSync", "execSync"]) {
  const original = childProcess[name];
  childProcess[name] = function (file, ...rest) {
    record({ kind: "spawn", file, args: Array.isArray(rest[0]) ? rest[0] : [] });
    return original.call(this, file, ...rest);
  };
}
syncBuiltinESMExports();

// Proves from inside the process under test that the guard is in place there.
if (process.env.T3_EGRESS_PROBE) {
  setTimeout(() => {
    fetch("http://egress-probe.invalid/").catch(() => {});
  }, 1000).unref();
}
record({ kind: "guard", pid: process.pid });
