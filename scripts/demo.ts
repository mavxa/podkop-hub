import assert from "node:assert/strict";
const cities = [
  "NL Amsterdam",
  "DE Frankfurt",
  "FI Helsinki",
  "SE Stockholm",
  "PL Warsaw",
  "FR Paris",
  "GB London",
  "CH Zürich",
  "AT Vienna",
  "JP Tokyo",
  "US Seattle",
  "ES Madrid",
];
const links = Array.from({ length: 124 }, (_, i) => {
  const transport =
    i >= 117 ? "ws" : i >= 100 ? "xhttp" : i % 5 === 3 ? "grpc" : "tcp";
  return `vless://00000000-0000-4000-8000-000000000001@n${i}.example:443?type=${transport}&security=reality&pbk=demo&sni=example.org#${cities[i % 12]} ${String(1 + Math.floor(i / 12)).padStart(2, "0")}`;
});
const result = Bun.spawnSync(
  [
    "cargo",
    "run",
    "-q",
    "--manifest-path",
    "backend/Cargo.toml",
    "--",
    "import",
  ],
  { stdin: Buffer.from(links.join("\n")), stderr: "inherit" },
);
assert.equal(result.exitCode, 0);
const { nodes } = JSON.parse(result.stdout.toString());
for (const [i, n] of nodes.entries()) {
  n.source = i % 4 ? "Atlas" : "Nord";
  n.enabled = i < 100;
  n.ms = i % 13 === 12 ? -1 : i % 9 === 8 ? null : 24 + ((i * 17) % 147);
}
assert.equal(nodes.length, 124);
assert.equal(nodes.filter((n: { enabled: boolean }) => n.enabled).length, 100);
await Bun.write(
  "frontend/public/demo.json",
  JSON.stringify({ nodes, active: nodes[0].id, section: "main" }),
);
