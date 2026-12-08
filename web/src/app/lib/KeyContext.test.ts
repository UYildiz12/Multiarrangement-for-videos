import { isLocalApiBase } from "./KeyContext";

describe("isLocalApiBase", () => {
    it("probes for keyless mode only against a backend on this machine", () => {
        expect(isLocalApiBase("http://127.0.0.1:8000")).toBe(true);
        expect(isLocalApiBase("http://localhost:8000")).toBe(true);
        expect(isLocalApiBase("")).toBe(true);
        expect(isLocalApiBase("https://multiarrangement-api-production.up.railway.app")).toBe(false);
    });
});
