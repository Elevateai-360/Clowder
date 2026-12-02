import { useId, useMemo } from "react";
import { buildCatSvg, stateById } from "../../cat-studio/cat-icons.js";
import type { AvatarState, Bot } from "../types";

interface CatAvatarProps {
  bot: Pick<Bot, "id" | "from" | "to">;
  /** the cat's expression: idle by default, working while it answers */
  state?: AvatarState;
  size?: number;
  className?: string;
}

/** lighten a hex colour toward white, for the icon's highlight stop */
function lighten(hex: string, amount = 0.42): string {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : clean;
  const num = Number.parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const mix = (channel: number) => Math.round(channel + (255 - channel) * amount);
  return `#${[mix(r), mix(g), mix(b)]
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * The bot's avatar: the animated dark cat icon from the cat-studio project, in
 * this bot's own colours, wearing the state its work is in.
 */
export function CatAvatar({ bot, state = "idle", size = 40, className }: CatAvatarProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  const markup = useMemo(() => {
    const cat = stateById[state] ?? stateById.idle;
    const colors = [lighten(bot.from), bot.from, bot.to];
    return buildCatSvg(cat, `av${bot.id}${uid}`, { size: null, colors, compact: true });
  }, [bot.from, bot.to, bot.id, state, uid]);

  return (
    <span
      className={className}
      style={{
        width: size,
        height: size,
        display: "inline-block",
        flex: "none",
        borderRadius: Math.round(size * 0.3),
        // a whisper of the bot's own colour, so a near-black cat still separates
        // from the near-black rail at 26–40 px
        background: `radial-gradient(circle at 50% 52%, ${bot.from}2e 0%, ${bot.from}12 46%, transparent 74%)`,
      }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}
