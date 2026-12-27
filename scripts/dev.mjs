import { spawn } from "node:child_process";

const isWindows = process.platform === "win32";
const npmCmd = isWindows ? "npm.cmd" : "npm";

const processes = [
  { name: "backend", args: ["run", "dev:backend"] },
  { name: "frontend", args: ["run", "dev:frontend"] },
].map(({ name, args }) => {
  const child = spawn(npmCmd, args, {
    stdio: "inherit",
    shell: isWindows,
  });

  child.on("exit", (code) => {
    if (code !== null && code !== 0) {
      console.error(`[dev] ${name} exited with code ${code}`);
    }
  });

  return child;
});

function shutdown() {
  for (const child of processes) {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
