/**
 * Which folder this is, whatever its name: another one may lie at the same place
 * later. The number of the disk is not part of it, for that changes with a
 * restart, but the uppermost folders of two disks share the same `ino`. Where
 * Linux does not know when a folder was made it may name its last change
 * instead: "?" stands behind a time that could be such a one.
 */
import fs from "node:fs";

export function identityOf(folder) {
  try {
    const { ino, birthtimeNs, ctimeNs } = fs.statSync(folder, { bigint: true });
    return `${ino} ${birthtimeNs}${process.platform === "linux" && birthtimeNs === ctimeNs ? " ?" : ""}`;
  } catch {
    return "";
  }
}

/** One that was just made has the "?" as well, and loses it with the first file in it. */
export function sameFolder(a, b) {
  const [one, two] = [a, b].map((text) => String(text || "").split(" "));
  return Boolean(a && b) && one[0] === two[0] && (one[1] === two[1] || (one[2] === "?" && two[2] === "?"));
}
