import { expect, test } from "bun:test";
import { siteFrameUrl, sitePreviewUrl } from "./site-preview.ts";

const app = "http://127.0.0.1:17317";
test("only explicit HTTP loopback ports with optional paths are accepted", () => {
  for (const value of ["http://127.0.0.1:3000/app?x=1#view", "http://localhost:80/", "http://[::1]:8080", "http://LOCALHOST:65535"]) {
    expect(sitePreviewUrl(value, app)).not.toBeNull();
  }
  for (const value of ["https://localhost:3000", "http://localhost", "http://localhost:0", "http://localhost:65536", "http://0.0.0.0:3000", "http://192.168.1.1:3000", "http://127.1:3000", "http://2130706433:3000", "http://localhost:3000@evil.example", "http://user@localhost:3000", "http://localhost.:3000", "http://localhost:3000\\@evil.example", "file:///tmp/x", "http://127.0.0.1:17317/a", "http://localhost:17317/a", "http://[::1]:17317/a"]) {
    expect(sitePreviewUrl(value, app)).toBeNull();
  }
});

test("maps IPv6 to the CSP-compatible localhost loopback without changing the accepted URL", () => {
  const parsed = sitePreviewUrl("http://[::1]:4321/path?x=1", app)!;
  expect(parsed.href).toBe("http://[::1]:4321/path?x=1");
  expect(siteFrameUrl(parsed).href).toBe("http://localhost:4321/path?x=1");
});
