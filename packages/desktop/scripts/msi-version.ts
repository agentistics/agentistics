/**
 * Windows MSI (WiX) version mapping — PURE.
 *
 * An MSI ProductVersion is `major.minor.build` with major ≤ 255, minor ≤ 255 and build ≤ 65535
 * (Windows Installer ignores a fourth field when comparing, so only three count). Our app version
 * (`2.262.2`) passed minor 255, and Tauri refuses it: "app version minor number cannot be greater
 * than 255". Only the MSI needs this; NSIS, macOS and Linux keep the real version, and so does the
 * app's own displayed version.
 *
 * The mapping packs (major, minor, patch) into the three MSI fields so that ordering is preserved
 * (it is strictly monotonic, so an upgrade still replaces the older install):
 *
 *   msiMajor = major + MAJOR_OFFSET            (offset 100: above every MSI shipped as `2.x.y`,
 *                                               which were all ≤ 2.255.y)
 *   msiMinor = floor(minor / 256)
 *   msiBuild = (minor % 256) * 256 + patch     (patch must be ≤ 255)
 *
 * 2.262.2 -> 102.1.1538. Capacity: majors up to 155, minors up to 65535, patches up to 255.
 */

export const MAJOR_OFFSET = 100;

const MAX_MAJOR = 255;
const MAX_MINOR = 255;
const MAX_BUILD = 65535;

export function msiVersion(version: string): string {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (!m) throw new Error(`not a x.y.z version: ${version}`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (patch > 255) throw new Error(`patch ${patch} exceeds 255 and cannot be packed into the MSI build field`);
  const out = [major + MAJOR_OFFSET, Math.floor(minor / 256), (minor % 256) * 256 + patch] as const;
  if (out[0] > MAX_MAJOR || out[1] > MAX_MINOR || out[2] > MAX_BUILD) {
    throw new Error(`version ${version} does not fit the MSI limits (got ${out.join('.')})`);
  }
  return out.join('.');
}

/** The Tauri `--config` override JSON that applies the MSI version for a given app version. */
export function msiConfigOverride(version: string): string {
  return JSON.stringify({ bundle: { windows: { wix: { version: msiVersion(version) } } } });
}

if (import.meta.main) {
  const v = process.argv[2];
  if (!v) throw new Error('usage: bun msi-version.ts <version>');
  process.stdout.write(msiConfigOverride(v));
}
