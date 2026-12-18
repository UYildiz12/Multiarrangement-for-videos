/** Message a participant sees when an invite or chain link cannot start a session. */
export function describeInviteError(err: unknown, language: "en" | "tr" = "en"): string {
    const msg = err instanceof Error ? err.message : "";
    const status = Number(/^API error (\d{3})/.exec(msg)?.[1] ?? 0);
    const tr = language === "tr";
    if (status === 404) {
        return tr
            ? "Bu bağlantı geçerli değil ya da artık kullanılamıyor. Araştırmacıdan yeni bir bağlantı isteyin."
            : "This link is not valid or no longer works. Ask the researcher for a new link.";
    }
    if (status === 429) {
        return tr ? "Çok fazla deneme yapıldı. Bir dakika bekleyip tekrar deneyin." : "Too many attempts. Wait a minute and try again.";
    }
    if (status === 400) {
        return tr
            ? "Bu çalışma henüz hazır değil. Araştırmacıyla iletişime geçin."
            : "This study is not ready yet. Contact the researcher.";
    }
    return tr
        ? "Oturum başlatılamadı. Sayfayı yenileyin ya da daha sonra tekrar deneyin."
        : "The session could not start. Reload the page or try again later.";
}
