// Character artwork uses a 120-unit head. Full portraits add articulated
// arms and feet below the same face, down to y=178.
const cast = {
  tombot:  { look: "chief",  tilt: 0,  beat: 7.2, gaze: "#fff9dd" },
  brody:   { look: "sleuth", tilt: 6,  beat: 5.9, gaze: "#ffdbcf" },
  pixel:   { look: "artist", tilt: -5, beat: 6.7, gaze: "#fff0a6" },
  scout:   { look: "pilot",  tilt: 5,  beat: 8.4, gaze: "#efffc5" },
  gitscout:{ look: "coder",  tilt: 4,  beat: 5.3, gaze: "#adffdd" },
  emailly: { look: "mail",   tilt: 3,  beat: 7.7, gaze: "#abfffb" },
  atlas:   { look: "reader", tilt: -6, beat: 9.1, gaze: "#f4e1ff" },
};

function personality(agent) {
  if (Object.hasOwn(cast, agent)) return cast[agent];
  // A custom agent keeps its expression and timing across renames and reloads.
  const hash = Array.from(agent).reduce((n, ch) => (Math.imul(n, 31) + ch.charCodeAt(0)) >>> 0, 0);
  const crew = Object.values(cast).slice(1);
  return { ...crew[hash % crew.length], tilt: (hash % 13) - 6, beat: 5 + hash % 48 / 10 };
}

function finishes(p, light, mid, dark) {
  return `
  <radialGradient id="${p}-shell" cx=".34" cy=".14" r=".94">
    <stop stop-color="${light}"/><stop offset=".56" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/>
  </radialGradient>
  <linearGradient id="${p}-edge" x2=".1" y2="1">
    <stop stop-color="white" stop-opacity=".9"/><stop offset=".22" stop-color="white" stop-opacity=".1"/>
    <stop offset=".75" stop-color="#141229" stop-opacity=".04"/><stop offset="1" stop-color="#1b1325" stop-opacity=".45"/>
  </linearGradient>
  <linearGradient id="${p}-glass" x2=".36" y2="1">
    <stop stop-color="#525162"/><stop offset=".3" stop-color="#25232c"/><stop offset=".84" stop-color="#14141d"/><stop offset="1" stop-color="#262334"/>
  </linearGradient>
  <linearGradient id="${p}-gold" x2="1" y2=".12">
    <stop stop-color="#a3541c"/><stop offset=".24" stop-color="#fff4a3"/><stop offset=".56" stop-color="#f3a12b"/><stop offset=".8" stop-color="#ffe784"/><stop offset="1" stop-color="#ae641b"/>
  </linearGradient>
  <linearGradient id="${p}-steel" x2="1" y2="0">
    <stop stop-color="#797987"/><stop offset=".32" stop-color="#fffdf6"/><stop offset=".6" stop-color="#dddce3"/><stop offset="1" stop-color="#787786"/>
  </linearGradient>
  <radialGradient id="${p}-blush" cx=".35" cy=".25" r=".8">
    <stop stop-color="#ffd0b3"/><stop offset="1" stop-color="#f27b79"/>
  </radialGradient>`;
}

function headwear(look, p, compact) {
  const gold = `url(#${p}-gold)`;
  const lens = (x, y, r, rim, width) => `
    <circle cx="${x}" cy="${y}" r="${r}" fill="#87bce9" fill-opacity=".17" stroke="#191424" stroke-width="${width+2}"/>
    <circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${rim}" stroke-width="${width}"/>
    <path d="M${x-r*.74} ${y}q1 -${r*.57} ${r*.68} -${r*.73}" fill="none" stroke="white" opacity=".68" stroke-width="2" stroke-linecap="round"/>`;
  switch (look) {
    case "chief":
      return `<g fill="${gold}" stroke="#ae6817" stroke-width=".8">
        <path d="M43 31L40 10 51 20 60 6 69 20 80 10 77 31Z" stroke-linejoin="round"/>
        <rect x="42" y="26" width="36" height="7" rx="2"/>
        <circle cx="40" cy="10" r="3.7"/><circle cx="60" cy="6" r="4"/><circle cx="80" cy="10" r="3.7"/>
        <path d="M60 19l4 5-4 5-4-5Z" fill="#ee534d"/>
      </g>
      <path d="M107 73Q111 97 81 95" fill="none" stroke="#413d43" stroke-width="4"/>
      <rect x="73" y="90" width="15" height="9" rx="4.5" fill="#302e38" stroke="${gold}" stroke-width="2"/>`;
    case "artist":
      return `<g transform="rotate(-9 57 25)">
        <path d="M55 18q-4 -9 5 -11" stroke="#793826" stroke-width="5" fill="none" stroke-linecap="round"/>
        <path d="M31 32Q18 21 46 15Q74 9 86 26Q90 35 31 32" fill="url(#${p}-shell)" stroke="#b76927" stroke-width="2"/>
        <rect x="33" y="28" width="49" height="6" rx="3" fill="#854422"/>
        <path d="M38 23Q49 16 63 18" stroke="#fff0ae" stroke-width="3" fill="none" stroke-linecap="round"/>
      </g><circle cx="91" cy="85" r="4" fill="#60d9ba"/>`;
    case "sleuth":
      return `<g class="${p}-prop">
        <path d="M91 79L109 98" stroke="#643e32" stroke-width="8" stroke-linecap="round"/>
        <path d="M91 78L99 86" stroke="${gold}" stroke-width="8"/>
        ${lens(79,65,18,gold,compact ? 5 : 4)}
      </g>`;
    case "pilot":
      return `<g stroke="${gold}" stroke-width="5"><path d="M19 32H101"/></g>
        ${lens(43,29,13,gold,4)}${lens(77,29,13,gold,4)}`;
    case "coder":
      return `<g class="${p}-prop"><path d="M60 34V18L71 12M60 21L51 11" stroke="#476e63" stroke-width="3.5" fill="none"/>
        <circle cx="51" cy="10" r="5" fill="#baffdd"/><circle cx="72" cy="11" r="5" fill="#68ffc4"/></g>`;
    case "mail":
      return `<g class="${p}-prop"><circle cx="90" cy="37" r="14" fill="#ee5361" stroke="#ffe3d5" stroke-width="1.5"/>
        <rect x="81" y="31" width="18" height="12" rx="2.5" fill="#fff6e7"/><path d="M81 32L90 38 99 32" stroke="#ee5361" stroke-width="2" fill="none"/></g>`;
    case "reader":
      return `<path d="M55 64Q60 60 65 64" fill="none" stroke="${gold}" stroke-width="3"/>
        ${lens(40,66,17,"#c4aac9",compact ? 4 : 2.5)}${lens(80,66,17,"#c4aac9",compact ? 4 : 2.5)}`;
  }
}

function expression(look, state, p, gaze, compact) {
  const eyes = x => {
    const closed = state === "sleeping" || state === "offline";
    const joy = state === "complete" || (state === "idle" && ["artist","mail"].includes(look));
    const wink = look === "sleuth" && state === "idle" && x === 40;
    const path = closed ? "M-9 0Q0 8 9 0" : wink ? "M-7 -5L7 0 -7 5" : "M-9 2Q0 -11 9 2";
    return `<g transform="translate(${x} 66)">${closed || joy || wink
      ? `<path d="${path}" stroke="${gaze}" stroke-width="${compact ? 6 : 4.8}" stroke-linejoin="round" stroke-linecap="round" fill="none"/>`
      : `<ellipse fill="${gaze}" rx="${compact ? 8.8 : 8}" ry="11.6"/><circle cx="-2" cy="-5" r="3.5" fill="#fff"/>`}</g>`;
  };
  const mouth = ["error","review"].includes(state) ? '<ellipse cx="60" cy="78" rx="3.5" ry="4"/>'
    : look === "coder" ? '<path d="M53 76q7 8 14 0" fill="none" stroke-width="2.7"/>'
    : '<path d="M52 76q4 6 8 0q4 6 8 0" fill="none" stroke-width="2.7"/>';
  return `<g class="${p}-eyes">${eyes(40)}${eyes(80)}</g>
    <g stroke="${gaze}" fill="${gaze}" stroke-linecap="round">${mouth}</g>`;
}

function face(look, state, p, gaze, compact) {
  const mirror = element => element + `<g transform="translate(120 0) scale(-1 1)">${element}</g>`;
  const shell = `url(#${p}-shell)`;
  const edge = `url(#${p}-edge)`;
  const outline = "M11 57 Q12 31 35 30 Q60 28 85 30 Q108 31 109 57 L109 80 Q108 103 87 104 Q60 106 33 104 Q12 103 11 80Z";
  return `
    ${mirror(`<path d="M14 39Q11 37 16 29L29 10Q34 4 38 13L47 34Z" fill="${shell}" stroke="${edge}" stroke-width="2"/>
      <path d="M21 35L32 16Q34 13 35 18L39 32Z" fill="url(#${p}-blush)"/>`)}
    <path d="${outline}" fill="${shell}" stroke="${edge}" stroke-width="2"/>
    <path d="${outline}" fill="${edge}" opacity=".55"/>
    <path d="M21 45Q28 31 55 34" stroke="white" opacity=".42" stroke-width="2" stroke-linecap="round" fill="none"/>
    ${look === "chief" ? mirror(`<rect x="4" y="55" width="12" height="31" rx="6" fill="url(#${p}-glass)" stroke="url(#${p}-steel)" stroke-width="2"/>`) : ""}
    <rect x="18" y="43" width="84" height="49" rx="12" fill="url(#${p}-glass)" stroke="#191724" stroke-opacity=".6" stroke-width="3"/>
    <rect x="18" y="43" width="84" height="49" rx="12" fill="none" stroke="${edge}" stroke-width="2"/>
    <path d="M21 63V55Q21 46 31 46H87Q46 49 21 63" fill="white" opacity=".11"/>
    ${expression(look,state,p,gaze,compact)}
    ${mirror(`<circle cx="20" cy="84" r="6.3" fill="url(#${p}-blush)"/>`)}
    ${headwear(look,p,compact)}`;
}

function uniform(look,p) {
  switch (look) {
    case "chief":
      return `<rect x="43" y="108" width="34" height="34" rx="4" fill="#936447"/>
        <rect x="45" y="110" width="30" height="30" rx="3" fill="#fff1d8"/>
        <rect x="52" y="106" width="16" height="6" rx="2" fill="#706775"/>
        <path d="M54 118h17M54 125h17M54 132h17" stroke="#827687" stroke-width="2.5"/>
        <path d="M49 118h3M49 125h3M49 132h3" stroke="#5b9ef9" stroke-width="3"/>`;
    case "artist":
      return `<path d="M41 125Q40 112 58 111C78 108 88 131 70 136Q55 143 53 132Q51 128 47 130Q41 132 41 125" fill="#ffe5b0" stroke="#bd8044" stroke-width="2"/>
        ${["#f56a53","#44a9ce","#71bb54","#885ad1"].map((c,i)=>`<circle cx="${48+i*8}" cy="${[121,117,118,123][i]}" r="3.6" fill="${c}"/>`).join("")}`;
    case "sleuth":
      return `<rect x="42" y="111" width="31" height="23" rx="2" fill="#ffe8cd" transform="rotate(-8 60 119)"/>
        <path d="M40 117H55L58 121H80V140H40Z" fill="#b93451" stroke="#fb9b93" stroke-width="2"/>`;
    case "coder":
      return `<rect x="40" y="111" width="40" height="28" rx="5" fill="#112630" stroke="#67dcac" stroke-width="2"/>
        <path d="M46 118L54 123 46 128" stroke="#84ffbc" stroke-width="3" fill="none"/><path class="${p}-cursor" d="M59 129h11" stroke="#84ffbc" stroke-width="3"/>`;
    case "mail":
      return `<g class="${p}-letter"><rect x="40" y="113" width="40" height="25" rx="3" fill="#fff2d8"/>
        <path d="M40 114L60 126 80 114" stroke="#b3937b" stroke-width="2" fill="none"/><circle cx="60" cy="126" r="4.5" fill="#eb5759"/></g>`;
    case "reader":
      return `<path d="M40 111Q50 108 60 113Q70 108 80 111V137Q70 134 60 139Q50 134 40 137Z" fill="#593277" stroke="#ffd288" stroke-width="2"/>
        <path d="M60 113V139 M45 119H55 M65 119H75" stroke="#fff3ce" stroke-width="2"/><path d="M70 110v10l3-3 3 3v-10" fill="#ff916a"/>`;
    case "pilot":
      return `<rect x="40" y="112" width="40" height="27" rx="5" fill="#849831" stroke="#e9fa96" stroke-width="2"/>
        <path d="M49 113V139 M71 113V139" stroke="#f1e9b2" stroke-width="3"/><rect x="54" y="119" width="12" height="7" fill="#ffe7bc" transform="rotate(-20 60 123)"/>`;
  }
}

function body(look, p, head) {
  const shell = `url(#${p}-shell)`, steel = `url(#${p}-steel)`;
  const arm = right => {
    const wave = (right && look === "chief") || (!right && ["pilot","sleuth"].includes(look));
    const x = right ? 86 : 34, hand = wave ? (right ? 101 : 19) : (right ? 94 : 26), y = wave ? 99 : 135;
    const pencil = look === "artist" && !right;
    return `<g class="${p}-${right ? "right" : "left"}">
      <path d="M${x} 112L${hand} ${y}" stroke="#776f74" stroke-width="13" stroke-linecap="round"/>
      <path d="M${x-1} 112L${hand-1} ${y}" stroke="#f3eee9" stroke-width="9" stroke-linecap="round"/>
      ${pencil ? `<path d="M28 148L13 100" stroke="#8d5129" stroke-width="6"/><path d="M16 110L13 99" stroke="${steel}" stroke-width="6"/><path d="M13 101Q4 100 9 86Q20 94 13 101" fill="#f27669"/>` : ""}
      <circle cx="${hand}" cy="${y}" r="11" fill="${shell}" stroke="url(#${p}-edge)" stroke-width="1.8"/>
      <path d="M${hand-4} ${y+5}l1 4m5-5 1 4" stroke="#302437" opacity=".42" stroke-width="1.8"/>
    </g>`;
  };
  return `<ellipse cx="60" cy="172" rx="41" ry="5" fill="#181524" opacity=".23"/>
    ${[44,76].map(x=>`<rect x="${x-7}" y="136" width="14" height="29" rx="7" fill="${steel}"/>
      <rect x="${x-12}" y="157" width="24" height="16" rx="7" fill="${shell}"/><rect x="${x-12}" y="169" width="24" height="5" rx="2" fill="#393541"/>`).join("")}
    <rect x="33" y="91" width="54" height="57" rx="18" fill="${shell}" stroke="url(#${p}-edge)" stroke-width="2"/>
    <rect x="37" y="97" width="46" height="10" rx="5" fill="#251d32" opacity=".32"/>
    ${uniform(look,p)}${head}${arm(false)}${arm(true)}`;
}

// Gestures pivot around the neck and shoulder joints. Each bot rests between
// gestures, and status indicators remain independent of the character pose.
function gesture(look, p, beat, full) {
  const poses = {
    chief:  "12%,23%{transform:translateY(3px) rotate(3deg)}18%{transform:translateY(-1px)}",
    sleuth: "20%,34%{transform:rotate(-8deg) translateX(-2px)}28%{transform:rotate(-6deg) translateX(3px)}",
    artist: "42%,55%{transform:rotate(8deg)}48%{transform:translateY(-4px) rotate(-3deg)}",
    pilot:  "57%,74%{transform:rotate(7deg)}66%{transform:rotate(-9deg) translateY(-3px)}",
    coder:  "30%,39%{transform:translateY(3px)}35%,44%{transform:translateY(-2px)}",
    mail:   "62%,82%{transform:rotate(-5deg)}71%{transform:translateY(-5px) rotate(3deg)}",
    reader: "13%,24%{transform:translateY(4px) rotate(7deg)}32%{transform:rotate(-4deg)}",
  };
  const prop = {
    sleuth: "20%,34%{transform:translate(-4px,2px)}28%{transform:translate(4px,-2px)}",
    coder: "30%,39%{transform:rotate(-14deg)}35%,44%{transform:rotate(12deg)}",
    mail: "62%,82%{transform:translateY(-6px)}72%{transform:translateY(1px) rotate(8deg)}",
  }[look];
  const arm = {
    chief: "12%,23%{transform:rotate(21deg)}18%,28%{transform:rotate(-14deg)}",
    sleuth: "21%,34%{transform:rotate(-24deg)}",
    artist: "41%,55%{transform:rotate(-14deg)}48%,62%{transform:rotate(18deg)}",
    pilot: "57%,74%{transform:rotate(-23deg)}66%{transform:rotate(12deg)}",
    coder: "30%,39%{transform:rotate(19deg)}35%,44%{transform:rotate(0deg)}",
    mail: "62%,82%{transform:rotate(23deg)}",
    reader: "13%,24%{transform:rotate(24deg)}",
  }[look];
  const right = ["chief","coder","mail","reader"].includes(look);
  const animate = (part,origin,frames) => `
.${p}-${part}{transform-origin:${origin};animation:${p}-${part} ${beat}s ease-in-out infinite}
@keyframes ${p}-${part}{0%,100%{transform:none}${frames}}`;
  return animate("pose","60px 93px",poses[look])
    + (prop ? animate("prop",look === "coder" ? "60px 30px" : "88px 42px",prop) : "")
    + (full ? animate(right ? "right" : "left",right ? "86px 112px" : "34px 112px",arm) : "")
    + (full && look === "mail" ? animate("letter","60px 125px","62%,82%{transform:translateY(-6px)}") : "")
    + (full && look === "coder" ? animate("cursor","60px 125px","25%,75%{opacity:0}50%{opacity:1}") : "");
}

export function robotCat(agent, state, p, palette, full, compact) {
  const {look, tilt, beat, gaze} = personality(agent || "tombot");
  const [light, mid, dark] = palette;
  const head = `<g transform="rotate(${tilt} 60 68)"><g class="${p}-pose">
        ${face(look,state,p,gaze,compact)}
      </g></g>`;
  const ivory = look === "chief" && mid === "#d9d9d9";
  return {
    defs: ivory ? finishes(p,"#fffffa","#fff3d7","#ae9680") : finishes(p,light,mid,dark),
    css: state === "idle" ? gesture(look,p,beat,full) : "",
    beat,
    art: full ? body(look, p, head) : head,
  };
}

