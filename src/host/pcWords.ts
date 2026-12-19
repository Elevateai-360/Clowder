/** The words that differ between the Windows and Mac versions of "This PC" computer use. */
export interface PcWords {
  appSource: string;
  os: string;
  machine: string;
}

export function pcWords(platform: NodeJS.Platform = process.platform): PcWords {
  return platform === "darwin"
    ? { appSource: "Applications folder", os: "macOS", machine: "this Mac" }
    : { appSource: "Start menu", os: "Windows", machine: "this PC" };
}
