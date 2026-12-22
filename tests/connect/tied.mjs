/** Runs a program that must not outlive the test: a killed test run closes our input, and then it goes. */
import { spawn } from "node:child_process";

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"] });
child.once("exit", (code, signal) => process.exit(signal ? 128 : code));
process.on("SIGTERM", () => child.kill("SIGTERM"));
process.stdin.on("end", () => child.kill("SIGKILL")).resume();
