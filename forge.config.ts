import type { ForgeConfig } from "@electron-forge/shared-types";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerDMG } from "@electron-forge/maker-dmg";
import { MakerZIP } from "@electron-forge/maker-zip";
import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { PublisherS3 } from "@electron-forge/publisher-s3";

import { type OsxSignOptions } from "@electron/packager/dist/types";
import { type NotaryToolCredentials } from "@electron/notarize/lib/types";

import {
  blueskyOAuthCallbackSchemeForMode,
  blueskyOAuthSchemeHandlerMimeTypeForMode,
} from "./src/bluesky_oauth/constants";

import { execSync } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";

// Make sure build path exists
const buildPath = path.join(__dirname, "build");
if (!fs.existsSync(buildPath)) {
  fs.mkdirSync(buildPath);
}
const assetsPath = path.join(__dirname, "assets");

// Ensure the vendor signtool.exe used by Squirrel is the Windows SDK version.
// The bundled vendor signtool.exe is too old for RFC 3161 timestamping with ECC
// certificates. We also need to restore it if a previous failed build left a
// stale SEA binary in its place.
if (os.platform() === "win32") {
  const vendorDir = path.join(
    __dirname,
    "node_modules",
    "electron-winstaller",
    "vendor",
  );
  const vendorSigntoolPath = path.join(vendorDir, "signtool.exe");
  const backupPath = path.join(vendorDir, "signtool-original.exe");

  // Clean up any stale SEA backup from a previous failed build
  if (fs.existsSync(backupPath)) {
    fs.unlinkSync(backupPath);
  }

  // Replace the vendor signtool.exe with the Windows SDK version
  const sdkSigntoolPath = findLatestSigntoolPath();
  if (sdkSigntoolPath) {
    console.log(
      `🔧 Replacing vendor signtool.exe with Windows SDK version: ${sdkSigntoolPath}`,
    );
    fs.copyFileSync(sdkSigntoolPath, vendorSigntoolPath);
  }
}

// Build the X archive site
if (os.platform() == "win32") {
  const scriptPath = path.join(__dirname, "scripts", "build-archive-sites.ps1");
  execSync(`powershell -ExecutionPolicy Bypass -File "${scriptPath}"`, {
    stdio: "inherit",
  });
} else {
  execSync(path.join(__dirname, "scripts", "build-archive-sites.sh"));
}

// Load the version from package.json
const packageJson = JSON.parse(fs.readFileSync("package.json", "utf8"));
const version = packageJson.version;

// Find the latest signtool.exe path
function findLatestSigntoolPath(): string {
  if (os.platform() !== "win32") {
    return "";
  }

  const baseDir = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
  const versionPrefix = "10.";

  try {
    // Read the directories in the base directory
    const directories = fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter(
        (dirent) =>
          dirent.isDirectory() && dirent.name.startsWith(versionPrefix),
      )
      .map((dirent) => dirent.name);

    if (directories.length === 0) {
      throw new Error("No version directories found");
    }

    // Sort the directories to find the largest version
    directories.sort((a, b) =>
      b.localeCompare(a, undefined, { numeric: true }),
    );

    // Get the largest version directory
    const latestVersionDir = directories[0];

    // Construct the path to signtool.exe
    const signtoolPath = path.join(
      baseDir,
      latestVersionDir,
      "x64",
      "signtool.exe",
    );

    // Check if signtool.exe exists
    if (!fs.existsSync(signtoolPath)) {
      throw new Error(`signtool.exe not found in ${signtoolPath}`);
    }

    return signtoolPath;
  } catch (error) {
    console.error("Error finding signtool.exe:", error);
    return "";
  }
}

function removeCodeSignatures(dir: string) {
  if (!fs.existsSync(dir)) return;

  const files = fs.readdirSync(dir);
  files.forEach((file) => {
    const filePath = path.join(dir, file);
    const stat = fs.lstatSync(filePath);

    if (stat.isDirectory()) {
      if (file === "_CodeSignature") {
        fs.rmSync(filePath, { recursive: true, force: true });
        console.log(`Removed: ${filePath}`);
      } else {
        removeCodeSignatures(filePath);
      }
    }
  });
}

// better-sqlite3 ships a prebuild for every platform and architecture in its
// npm package (prebuilds/<platform>-<arch>.node). Build tooling chokes on the
// ones that don't belong in the target package: Squirrel's signtool rejects
// Mach-O/ELF binaries on Windows, and rpmbuild's brp-strip can't parse
// foreign-arch ELFs on Linux. Keep only the prebuilds for the target
// platform. On Linux and Windows only the target architecture is kept; on
// darwin both architectures are kept because universal builds merge the
// separately packaged x64 and arm64 apps and require the same files in both.
function stripForeignPrebuilds(
  buildPath: string,
  platform: "linux" | "win32" | "darwin" | "mas",
  arch: string,
) {
  const prebuildsDir = path.join(
    buildPath,
    "node_modules",
    "better-sqlite3",
    "prebuilds",
  );
  if (!fs.existsSync(prebuildsDir)) return;

  const archSuffix =
    arch === "x64" || arch === "arm64" ? `-${arch}.node` : null;
  const keep = (file: string): boolean => {
    if (platform === "linux") {
      if (archSuffix === null) {
        return file.startsWith("linux-") || file.startsWith("linuxmusl-");
      }
      return file === `linux${archSuffix}` || file === `linuxmusl${archSuffix}`;
    }
    if (platform === "win32") {
      if (archSuffix === null) return file.startsWith("win32-");
      return file === `win32${archSuffix}`;
    }
    // darwin and mas: keep both architectures; universal merges need both.
    return file.startsWith("darwin-");
  };

  for (const file of fs.readdirSync(prebuildsDir)) {
    if (!file.endsWith(".node")) continue;
    if (keep(file)) continue;
    fs.rmSync(path.join(prebuildsDir, file));
    console.log(`Removed foreign-platform prebuild: ${file}`);
  }
}

// The scheme a Bluesky authorization comes back on. It is derived rather than
// spelled out, because the app matches incoming callbacks against the same
// derivation: the two disagreeing is what broke the callback in #699.
const callbackScheme = blueskyOAuthCallbackSchemeForMode(process.env.CYD_ENV);
const protocols = [
  {
    name: process.env.CYD_ENV == "prod" ? "Cyd" : "Cyd Dev",
    schemes: [callbackScheme],
  },
];
const mimeTypeScheme = blueskyOAuthSchemeHandlerMimeTypeForMode(
  process.env.CYD_ENV,
);

// macOS signing and notarization options
let osxSign: OsxSignOptions | undefined;
let osxNotarize: NotaryToolCredentials | undefined;
if (process.env.MACOS_RELEASE === "true") {
  // Set by scripts/make.js, which also preflights that this identity actually
  // exists in the keychain. Signing must not fall back to a hardcoded string
  // here, or the preflight could pass while signing uses a different identity.
  const identity = process.env.MACOS_SIGNING_IDENTITY;
  if (!identity) {
    throw new Error(
      "MACOS_SIGNING_IDENTITY is not set. Build macOS releases via " +
        "`npm run publish-dev` / `npm run publish-prod` so scripts/make.js can " +
        "set it and verify the identity is in the keychain.",
    );
  }

  osxSign = {
    identity,
    optionsForFile: (filePath) => {
      const entitlementDefault = path.join(
        assetsPath,
        "entitlements",
        "default.plist",
      );
      const entitlementGpu = path.join(assetsPath, "entitlements", "gpu.plist");
      const entitlementPlugin = path.join(
        assetsPath,
        "entitlements",
        "plugin.plist",
      );
      const entitlementRenderer = path.join(
        assetsPath,
        "entitlements",
        "renderer.plist",
      );

      if (filePath.includes("(Plugin).app")) {
        return {
          entitlements: entitlementPlugin,
        };
      } else if (filePath.includes("(GPU).app")) {
        return {
          entitlements: entitlementGpu,
        };
      } else if (filePath.includes("(Renderer).app")) {
        return {
          entitlements: entitlementRenderer,
        };
      }
      return {
        entitlements: entitlementDefault,
      };
    },
  };

  osxNotarize = {
    appleId: process.env.APPLE_ID ? process.env.APPLE_ID : "",
    appleIdPassword: process.env.APPLE_PASSWORD
      ? process.env.APPLE_PASSWORD
      : "",
    teamId: "G762K6CH36",
  };
} else if (os.platform() === "darwin") {
  // Unsigned local builds: ad-hoc sign so universal builds package. Electron's
  // arm64 dist is linker-signed while its x64 dist is not; without a signing
  // identity the fuses plugin re-signs the arm64 slice, and packager's
  // post-merge re-seal then refuses to preserve metadata from the resulting
  // fat binaries ("code object is not signed at all"). Ad-hoc signing keeps
  // both slices consistently signed. Publish builds use the real identity above.
  // See electron/packager#1952.
  osxSign = {
    identity: "-",
    identityValidation: false,
  };
}

const config: ForgeConfig = {
  packagerConfig: {
    name: process.env.CYD_ENV == "prod" ? "Cyd" : "Cyd Dev",
    executableName:
      os.platform() == "linux"
        ? process.env.CYD_ENV == "prod"
          ? "cyd"
          : "cyd-dev"
        : process.env.CYD_ENV == "prod"
          ? "Cyd"
          : "Cyd Dev",
    appBundleId:
      process.env.CYD_ENV == "prod"
        ? "systems.lockdown.cyd"
        : "systems.lockdown.cyd-dev",
    appCopyright: `Copyright ${new Date().getFullYear()} Lockdown Systems LLC`,
    asar: true,
    // Workaround for electron-forge > 7.4.0 not including node_modules in asar
    // See: https://github.com/electron/forge/issues/3934
    ignore: (file: string) => {
      if (!file) return false;
      if (file.startsWith("/.vite")) return false;
      // DMG-making toolchain (appdmg and its dependencies) is only used by
      // MakerDMG on the host at package time; the app never loads it, and its
      // arm64-only Mach-O binaries are byte-identical in both arch builds,
      // which breaks the universal binary merge.
      if (
        [
          "/node_modules/appdmg",
          "/node_modules/macos-alias",
          "/node_modules/fs-xattr",
          "/node_modules/ds-store",
        ].some((p) => file === p || file.startsWith(`${p}/`))
      ) {
        return true;
      }
      if (file.startsWith("/node_modules")) return false;
      return true;
    },
    // better-sqlite3 ships the same prebuilt darwin-x64 and darwin-arm64
    // binaries in the npm tarball, so both arch builds contain byte-identical
    // Mach-O files. They are N-API and correct as-is; let the universal merger
    // keep them instead of "lipo"-ing (or erroring on) them.
    osxUniversal: {
      x64ArchFiles: "**/better-sqlite3/prebuilds/*.node",
    },
    icon: path.join(assetsPath, "icon"),
    beforeAsar: [
      // Copy the config.json file to the build path so it can be bundled
      // via extraResource. Packager >= 15 hooks take a single HookFunctionArgs
      // object and return void | Promise<void> (no callback).
      () => {
        const cydEnv = process.env.CYD_ENV || "prod";
        const cydConfigPath = path.join(__dirname, "config", `${cydEnv}.json`);
        const cydConfigDestPath = path.join(buildPath, "config.json");
        fs.copyFileSync(cydConfigPath, cydConfigDestPath);
      },
    ],
    extraResource: [
      path.join(buildPath, "x-archive.zip"),
      path.join(buildPath, "config.json"),
      path.join(assetsPath, "icon.png"),
    ],
    protocols: protocols,
    osxSign: osxSign,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    osxNotarize: osxNotarize as any,
  },
  // Only better-sqlite3 is loaded inside Electron and needs rebuilding against
  // Electron's headers. appdmg's native deps (macos-alias, fs-xattr) are
  // build-time tools that run under Node, and macos-alias's nan does not
  // compile against Electron 44's V8, which fails the whole package step.
  rebuildConfig: {
    onlyModules: ["better-sqlite3"],
  },
  makers: [
    // Windows
    new MakerSquirrel({
      iconUrl: "https://releases.lockdown.systems/cyd/icon.ico",
      name: process.env.CYD_ENV == "prod" ? "Cyd" : "CydDev",
      setupIcon: path.join(assetsPath, "installer-icon.ico"),
      loadingGif: path.join(assetsPath, "installer-loading.gif"),
      signWithParams:
        process.env.WINDOWS_RELEASE === "true"
          ? `/v /n "Lockdown Systems LLC" /fd sha256 /td sha256 /tr http://ts.harica.gr /d "${process.env.CYD_ENV == "prod" ? "Cyd" : "Cyd Dev"}"`
          : undefined,
      // For auto-updates
      remoteReleases: `https://releases.lockdown.systems/cyd/${process.env.CYD_ENV}/windows/${process.arch}`,
      noDelta: process.env.WINDOWS_RELEASE === "true" ? false : true,
    }),
    // macOS DMG
    new MakerDMG({
      name:
        process.env.CYD_ENV == "prod" ? `Cyd ${version}` : `Cyd Dev ${version}`,
      background: path.join(assetsPath, "dmg-background.png"),
      icon: path.join(assetsPath, "installer-icon.icns"),
      iconSize: 110,
      overwrite: true,
      contents: [
        {
          x: 270,
          y: 142,
          type: "file",
          path:
            process.env.CYD_ENV == "prod"
              ? `${process.cwd()}/out/Cyd-darwin-universal/Cyd.app`
              : `${process.cwd()}/out/Cyd Dev-darwin-universal/Cyd Dev.app`,
        },
        { x: 428, y: 142, type: "link", path: "/Applications" },
      ],
      additionalDMGOptions: {
        window: {
          size: {
            width: 540,
            height: 290,
          },
        },
      },
    }),
    // macOS ZIP, for auto-updates
    new MakerZIP({
      macUpdateManifestBaseUrl: `https://releases.lockdown.systems/cyd/${process.env.CYD_ENV}/macos/universal`,
    }),
    // Linux RPM
    new MakerRpm({
      // @ts-expect-error I think the typescript definitions are wrong, but this should work
      icon: path.join(assetsPath, "icon.png"),
      homepage: "https://cyd.social",
      categories: ["Utility", "Network"],
      description: "Claw back your data from Big Tech",
      productName: process.env.CYD_ENV == "prod" ? "Cyd" : "Cyd Dev",
      bin: process.env.CYD_ENV == "prod" ? "cyd" : "cyd-dev",
      name: process.env.CYD_ENV == "prod" ? "cyd" : "cyd-dev",
      mimeType: [mimeTypeScheme],
    }),
    // Linux Debian
    new MakerDeb({
      options: {
        icon: path.join(assetsPath, "icon.png"),
        maintainer: "Lockdown Systems LLC",
        homepage: "https://cyd.social",
        categories: ["Utility", "Network"],
        description: "Claw back your data from Big Tech",
        productName: process.env.CYD_ENV == "prod" ? "Cyd" : "Cyd Dev",
        bin: process.env.CYD_ENV == "prod" ? "cyd" : "cyd-dev",
        name: process.env.CYD_ENV == "prod" ? "cyd" : "cyd-dev",
        mimeType: [mimeTypeScheme],
      },
    }),
  ],
  publishers: [
    new PublisherS3({
      accessKeyId: process.env.DO_SPACES_KEY,
      secretAccessKey: process.env.DO_SPACES_SECRET,
      bucket: "lockdownsystems-releases",
      endpoint: "https://sfo3.digitaloceanspaces.com",
      region: "sfo3",
      folder: process.env.CYD_ENV,
      public: true,
      // electron-forge >= 8 calls keyResolver with a single options object,
      // not positional (fileName, platform, arch) arguments.
      keyResolver: ({
        fileName,
        platform,
        arch,
      }: {
        fileName: string;
        platform: string;
        arch: string;
        version: string;
      }) => {
        if (platform == "win32") {
          platform = "windows";
        }
        if (platform == "darwin") {
          platform = "macos";
        }
        return `cyd/${process.env.CYD_ENV}/${platform}/${arch}/${fileName}`;
      },
    }),
  ],
  hooks: {
    packageAfterPrune: async (
      forgeConfig,
      buildPath,
      electronVersion,
      platform,
      arch,
    ) => {
      // Drop prebuilds for other platforms/architectures. Windows: Squirrel
      // signs every *.node file and rejects Mach-O/ELF binaries. Linux:
      // rpmbuild's brp-strip can't parse foreign-arch ELFs.
      stripForeignPrebuilds(buildPath, platform, arch);

      // Delete pre-existing code signatures from the app bundle, as this prevents the unversal binary from merging correctly
      if (platform !== "darwin") {
        return;
      }

      console.log("🍎 Deleting pre-existing code signatures from app bundle");
      const appPath = path.join(buildPath, "..", "..", "..");
      removeCodeSignatures(appPath);
    },
  },
  plugins: [
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: "src/main.ts",
          config: "vite.main.config.mts",
        },
        {
          entry: "src/preload.ts",
          config: "vite.preload.config.mts",
        },
      ],
      renderer: [
        {
          name: "main_window",
          config: "src/renderer/vite.config.mts",
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
