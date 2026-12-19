import { useEffect, useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import type { AccountStatus } from "../desktop";
import { setPrefs } from "../state/actions";
import { getState } from "../state/store";
import { bootDone, bootStatus } from "../lib/boot";

const NONE: AccountStatus = { configured: false, user: null, signingIn: false };

/** Follows the account status from the main process. Null until the first answer. */
export function useAccount(): AccountStatus | null {
  const api = window.desktop?.account;
  const [status, setStatus] = useState<AccountStatus | null>(api ? null : NONE);
  useEffect(() => {
    if (!api) return;
    let live = true;
    void api
      .status()
      .then((s) => live && setStatus(s))
      .catch(() => live && setStatus(NONE));
    const off = api.onChange((s) => setStatus(s));
    return () => {
      live = false;
      off();
    };
  }, [api]);
  return status;
}

/** Clowder opens only for a signed-in Google account (when this build has accounts). */
export function AccountGate({ children }: { children: React.ReactNode }) {
  const status = useAccount();
  const user = status?.user;

  // first sign-in: use the Google name if the user never set one
  useEffect(() => {
    if (!user) return;
    const current = getState().prefs.displayName;
    if (!current || current === "You") setPrefs({ displayName: user.name.split(" ")[0] || user.name });
  }, [user]);

  // the boot splash (index.html) stays up meanwhile; say what it waits on
  if (!status) {
    bootStatus("Checking your sign-in…");
    return <div className="h-full w-full bg-canvas" />;
  }
  if (status.configured && !status.user) return <SignIn status={status} />;
  return <>{children}</>;
}

function SignIn({ status }: { status: AccountStatus }) {
  const api = window.desktop?.account;
  const [error, setError] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const shown = error ?? status.error;

  useEffect(() => bootDone({ celebrate: false }), []);

  const start = () => {
    setError(undefined);
    void api?.signIn().catch((e: unknown) => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't start sign-in."));
  };

  return (
    <main className="grid h-full w-full place-items-center overflow-y-auto bg-canvas p-5">
      <div className="panel-feature w-full max-w-[440px] animate-rise-in rounded-[26px] bg-panel px-6 py-10 text-center ring-1 ring-white/10 sm:px-10">
        <img src="./icon.png" alt="" className="mx-auto mb-5 size-16 rounded-[18px]" />
        <h1 className="text-[26px] font-semibold tracking-[-0.035em] text-ink">Sign in to Clowder</h1>
        <p className="mx-auto mt-2 max-w-[340px] text-[13px] leading-5 text-ink-secondary">
          Your Google account is your Clowder ID. It lets teammates share agents with you, and you with them.
        </p>

        {status.signingIn ? (
          <div className="mt-7 rounded-[14px] bg-white/[0.03] p-4 ring-1 ring-white/[0.07]">
            <p className="flex items-center justify-center gap-2 text-[13px] text-ink">
              <Loader2 size={15} className="animate-spin text-accent" /> Finish signing in in your browser…
            </p>
            <p className="mt-1.5 text-[12px] text-ink-tertiary">Pick your Google account there, then come back here.</p>
            {status.link && (
              <p className="mt-1.5 text-[12px] text-ink-tertiary">
                No browser opened?{" "}
                <button
                  type="button"
                  className="text-accent underline-offset-2 hover:underline"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(status.link!)
                      .then(() => setCopied(true))
                      .catch(() => setCopied(false))
                  }
                >
                  {copied ? "Link copied. Paste it into your browser." : "Copy the sign-in link"}
                </button>
              </p>
            )}
            <div className="mt-3 flex justify-center gap-2">
              <button type="button" onClick={start} className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink ring-1 ring-white/[0.12] transition hover:bg-white/[0.06]">
                Open the page again
              </button>
              <button type="button" onClick={() => void api?.cancel()} className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-tertiary transition hover:text-ink">
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={start}
            className="mx-auto mt-7 flex h-11 w-full max-w-[300px] items-center justify-center gap-3 rounded-[10px] bg-white text-[14px] font-medium text-[#1f1f1f] shadow-sm transition hover:bg-white/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <GoogleMark />
            Continue with Google
          </button>
        )}

        {shown && !status.signingIn && (
          <p role="alert" className="mx-auto mt-3 max-w-[340px] text-[12.5px] leading-5 text-danger">
            {shown}
          </p>
        )}

        <p className="mx-auto mt-8 flex max-w-[340px] items-start justify-center gap-2 text-left text-[11.5px] leading-4 text-ink-tertiary">
          <ShieldCheck size={14} className="mt-px shrink-0" />
          Signing in gives Clowder only your name and email. Your agents, chats and keys aren't uploaded to Clowder. An agent leaves this computer only when you share it.
        </p>
      </div>
    </main>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
