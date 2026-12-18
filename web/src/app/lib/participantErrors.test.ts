import { describeInviteError } from "./participantErrors";

describe("describeInviteError", () => {
    it("explains an unknown or expired link without the raw API text", () => {
        const msg = describeInviteError(new Error('API error 404: {"detail":"Invite not found"}'));
        expect(msg).toBe("This link is not valid or no longer works. Ask the researcher for a new link.");
        expect(msg).not.toContain("API error");
    });

    it("covers rate limits, unready studies and anything else", () => {
        expect(describeInviteError(new Error("API error 429: slow down"))).toContain("Wait a minute");
        expect(describeInviteError(new Error('API error 400: {"detail":"Study has no stimuli"}'))).toContain("not ready");
        expect(describeInviteError(new Error("Failed to fetch"))).toContain("could not start");
        expect(describeInviteError(new Error("API error 404: x"), "tr")).toContain("bağlantı");
    });
});
