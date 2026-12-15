import { useCallback, useEffect, useRef, useState } from "react";
import { Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { confirmDialog } from "./ConfirmDialog";
import { useAccount } from "./SignIn";
import { toast } from "../state/actions";
import { formatAgo } from "../lib/schedule";

const btn = "flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] text-ink ring-1 ring-white/[0.1] transition hover:bg-white/[0.06] disabled:opacity-40";
const NO_LONGER_WAITING = "This pairing is no longer waiting.";

type Phone = { id: string; name: string; platform: string; createdAt: string; lastSeenAt: string | null };
type Code = { code: string; qr: string; expiresAt: number; img: string };

const clean = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Something went wrong");
const platformLabel = (p: string) => (p === "android" ? "Android" : p === "ios" ? "iPhone" : p);
const dashed = (code: string) => (code.length > 4 && !code.includes("-") ? `${code.slice(0, 4)}-${code.slice(4)}` : code);
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** Settings → Paired phones: pair a phone with a QR code, and see or unpair the phones already paired. */
export function PairedPhonesSection({
  Title,
  Group,
}: {
  Title: (p: { title: string; sub?: string }) => React.ReactElement;
  Group: (p: { title: string; children: React.ReactNode }) => React.ReactElement;
}) {
  const api = window.desktop?.mobile;
  const account = useAccount();
  const signedIn = !!account?.user;
  const [phones, setPhones] = useState<Phone[] | null>(null);
  const [code, setCode] = useState<Code | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [signingIn, setSigningIn] = useState(false);
  // while the Approve/Decline dialog is up, no other confirmDialog may open (it would decline the pairing)
  const [claimPending, setClaimPending] = useState(false);
  const asked = useRef<string | null>(null);

  const refresh = useCallback(() => {
    void api
      ?.devices()
      .then(setPhones)
      .catch(() => setPhones([]));
  }, [api]);

  useEffect(() => {
    if (signedIn) refresh();
  }, [signedIn, refresh]);

  // a code on screen counts down; at zero it is replaced by "Make a new code"
  useEffect(() => {
    if (!code) return;
    const t = window.setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= code.expiresAt) {
        setCode(null);
        setExpired(true);
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [code]);

  useEffect(() => {
    if (!api) return;
    return api.onPairing((p) => {
      if (p.state === "claimed") {
        if (asked.current === p.id) return;
        asked.current = p.id;
        void (async () => {
          setClaimPending(true);
          const ok = await confirmDialog({ title: p.deviceName ? `Connect a phone calling itself "${p.deviceName}"?` : "Connect this phone?", body: "The phone chose that name, so check it is yours. It will see your agents' status and can approve requests, answer questions, review tasks and pause agents.", confirmLabel: "Approve", cancelLabel: "Decline" });
          setClaimPending(false);
          try {
            await api.pairDecide(p.id, ok);
          } catch (e) {
            const m = clean(e);
            toast(m.includes("P0002") ? NO_LONGER_WAITING : m);
          }
        })();
      } else if (p.state === "approved") {
        setCode(null);
        setExpired(false);
        refresh();
      } else if (p.state === "declined" || p.state === "expired") {
        setCode(null);
        setExpired(true);
      }
    });
  }, [api, refresh]);

  if (!api) {
    return (
      <>
        <Title title="Paired phones" sub="Watch your agents from your phone." />
        <Group title="Paired phones">
          <p className="px-3.5 py-3 text-[12px] text-ink-tertiary">Pairing a phone is done from the desktop app.</p>
        </Group>
      </>
    );
  }

  const start = async () => {
    setBusy(true);
    setExpired(false);
    try {
      const r = await api.pairStart();
      if (!r.ok) return;
      const img = await QRCode.toDataURL(r.qr, { errorCorrectionLevel: "M", margin: 2, width: 416 });
      setNow(Date.now());
      setCode({ code: r.code, qr: r.qr, expiresAt: r.expiresAt, img });
    } catch (e) {
      toast(clean(e));
    } finally {
      setBusy(false);
    }
  };

  const signIn = () => {
    setSigningIn(true);
    void window.desktop?.account
      ?.signIn()
      .catch((e: unknown) => toast(clean(e)))
      .finally(() => setSigningIn(false));
  };

  const unpair = async (p: Phone) => {
    if (!(await confirmDialog({ title: `Unpair ${p.name}?`, body: "It stops seeing your agents right away. To use it again, pair it again.", confirmLabel: "Unpair", danger: true }))) return;
    try {
      await api.unpair(p.id);
      toast(`${p.name} unpaired`);
    } catch (e) {
      toast(clean(e));
    }
    refresh();
  };

  return (
    <>
      <Title title="Paired phones" sub="Watch your agents from your phone." />
      <Group title="Paired phones">
        {!signedIn ? (
          <div className="space-y-2 px-3.5 py-3">
            <p className="text-[12.5px] text-ink">Sign in to your Clowder account to pair a phone.</p>
            {account?.configured !== false && (
              <button type="button" className={btn} disabled={signingIn || account?.signingIn} onClick={signIn}>
                Sign in
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-white/[0.05]">
            <div className="px-3.5 py-3">
              {code ? (
                <div className="flex flex-wrap items-center gap-4">
                  <img src={code.img} alt="QR code to scan with the Clowder app on your phone" width={208} height={208} className="size-[208px] shrink-0 rounded-[8px] bg-white [image-rendering:pixelated]" />
                  <div className="min-w-0 space-y-1">
                    <p className="text-[11.5px] text-ink-tertiary">Scan this with the Clowder app, or type the code.</p>
                    <p className="font-mono text-[20px] tracking-[0.12em] text-ink">{dashed(code.code)}</p>
                    <p className="text-[11.5px] text-ink-tertiary" aria-live="off">
                      Expires in {clock(Math.max(0, code.expiresAt - now))}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" className={btn} disabled={busy || claimPending} aria-disabled={busy || claimPending} onClick={() => void start()}>
                    <Smartphone size={13} /> {expired ? "Make a new code" : "Pair a phone"}
                  </button>
                  {expired && <span className="text-[11.5px] text-ink-tertiary">That code is no longer valid.</span>}
                </div>
              )}
            </div>
            {phones?.length === 0 && <p className="px-3.5 py-3 text-[12px] text-ink-tertiary">No phones paired yet.</p>}
            {phones?.map((p) => (
              <div key={p.id} className="flex items-start gap-3 px-3.5 py-3">
                <Smartphone size={16} className="mt-0.5 text-ink-tertiary" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12.5px] text-ink">{p.name}</p>
                  <p className="text-[11.5px] text-ink-tertiary">
                    {platformLabel(p.platform)} · Paired {new Date(p.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · Last seen{" "}
                    {p.lastSeenAt ? formatAgo(new Date(p.lastSeenAt).getTime()) : "Never"}
                  </p>
                </div>
                <button type="button" className={btn} disabled={claimPending} aria-disabled={claimPending} title={claimPending ? "Answer the pairing request first" : undefined} aria-label={`Unpair ${p.name}`} onClick={() => void unpair(p)}>
                  Unpair
                </button>
              </div>
            ))}
          </div>
        )}
      </Group>
    </>
  );
}
