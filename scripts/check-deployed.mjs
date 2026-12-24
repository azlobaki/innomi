// Checks a deployed copy: the pages answer, carry the headers of vercel.json,
// set no cookie, and so do the scripts, since the worker that reads documents
// only obeys the policy sent with its own file.
// Usage: node scripts/check-deployed.mjs https://innomi.vercel.app
import { readFileSync } from "node:fs";

const base = process.argv[2];
if (!base) {
  console.error("Usage: node scripts/check-deployed.mjs <url>");
  process.exit(2);
}
const { headers } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).headers[0];
const failures = [];

async function check(path) {
  const response = await fetch(new URL(path, base), { redirect: "error" });
  if (!response.ok) failures.push(`${path}: HTTP ${response.status}`);
  for (const { key, value } of headers) {
    const sent = response.headers.get(key);
    if (sent !== value) failures.push(`${path}: ${key} is ${JSON.stringify(sent)}`);
  }
  if (response.headers.has("set-cookie")) failures.push(`${path}: sets a cookie`);
  return response.text();
}

const home = await check("/");
if (!home.includes("Innomi")) failures.push("/: not the Innomi page");
await check("/mentions-legales");
const script = /\/_next\/static\/[^"\\]+\.js/.exec(home)?.[0];
if (script) await check(script);
else failures.push("/: no script found");

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`${base}: pages, headers and scripts as expected`);
