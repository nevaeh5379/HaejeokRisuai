import { registerPlugin } from "@capacitor/core";
import {
  alertClear,
  alertConfirm,
  alertError,
  alertProgress,
  alertSelect,
} from "../gui/alert";
import * as m from "src/paraglide/messages";
import { isCapacitorAndroid, isTauri } from "./platform";
import { z } from "zod";
import { appVer } from "./appVersion";
import { getUpdateChannel, type UpdateChannel } from "./updateChannel";

const UPDATE_REMINDER_KEY = "risu_update_reminder";

type ListenerHandle = { remove(): Promise<void> };

const androidUpdate = z.object({
  available: z.boolean(),
  latestVersion: z.string().min(1),
});

const desktopUpdate = z
  .object({
    rid: z.number().int(),
    version: z.string(),
    currentVersion: z.string(),
    rawJson: z.object({ tag: z.string().min(1) }),
  })
  .nullable();

type AndroidDownloadProgress = {
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
};

interface NativeUpdaterPlugin {
  check(options: { channel: UpdateChannel }): Promise<unknown>;
  downloadAndInstall(options: {
    channel: UpdateChannel;
    tag: string;
  }): Promise<void>;
  addListener(
    eventName: "downloadProgress",
    listener: (event: AndroidDownloadProgress) => void,
  ): Promise<ListenerHandle>;
}

const nativeUpdater = isCapacitorAndroid
  ? registerPlugin<NativeUpdaterPlugin>("NativeUpdater")
  : null;

const reminderSchema = z.object({
  version: z.string(),
  until: z.number().optional(),
  ignored: z.boolean().optional(),
});
type UpdateReminder = z.infer<typeof reminderSchema>;

interface UpdateCandidate {
  version: string;
  close?: () => Promise<void>;
  install: () => Promise<void>;
}

let activeUpdateCheck: Promise<void> | null = null;

function getUpdateReminder(): UpdateReminder | null {
  const stored = localStorage.getItem(UPDATE_REMINDER_KEY);
  return stored === null ? null : reminderSchema.parse(JSON.parse(stored));
}

function setUpdateReminder(version: string, days: number): void {
  localStorage.setItem(
    UPDATE_REMINDER_KEY,
    JSON.stringify({
      version,
      until: Date.now() + days * 24 * 60 * 60 * 1000,
    } satisfies UpdateReminder),
  );
}

function ignoreUpdate(version: string): void {
  localStorage.setItem(
    UPDATE_REMINDER_KEY,
    JSON.stringify({ version, ignored: true } satisfies UpdateReminder),
  );
}

function clearUpdateReminder(): void {
  localStorage.removeItem(UPDATE_REMINDER_KEY);
}

function isUpdateReminderActive(version: string): boolean {
  const reminder = getUpdateReminder();
  if (!reminder) return false;
  if (reminder.version !== version) {
    clearUpdateReminder();
    return false;
  }
  if (reminder.ignored) return true;
  if ((reminder.until ?? 0) > Date.now()) return true;
  clearUpdateReminder();
  return false;
}

function showDownloadProgress(
  version: string,
  downloaded: number,
  total: number,
): void {
  const percent = total > 0 ? (downloaded / total) * 100 : 0;
  alertProgress(`Updating to ${version}...`, percent);
}

async function getTauriUpdate(
  channel: UpdateChannel,
): Promise<UpdateCandidate | null> {
  if (!isTauri) return null;
  const [{ Update }, { relaunch }, { invoke }] = await Promise.all([
    import("@tauri-apps/plugin-updater"),
    import("@tauri-apps/plugin-process"),
    import("@tauri-apps/api/core"),
  ]);
  const metadata = desktopUpdate.parse(
    await invoke("check_channel_update", { channel }),
  );
  if (!metadata) return null;
  const update = new Update(metadata);
  const version = metadata.rawJson.tag;

  return {
    version,
    close: () => update.close(),
    install: async () => {
      let downloaded = 0;
      let total = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
          showDownloadProgress(version, 0, total);
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          showDownloadProgress(version, downloaded, total);
        } else {
          alertProgress(`Updating to ${version}...`, 100);
        }
      });
      await relaunch();
    },
  };
}

async function getAndroidUpdate(
  channel: UpdateChannel,
): Promise<UpdateCandidate | null> {
  if (!nativeUpdater) return null;
  const checked = androidUpdate.parse(await nativeUpdater.check({ channel }));
  if (!checked.available) return null;
  return {
    version: checked.latestVersion,
    install: async () => {
      const listener = await nativeUpdater.addListener(
        "downloadProgress",
        (event) => {
          if (event.totalBytes > 0) {
            alertProgress(
              `Updating to ${checked.latestVersion}...`,
              event.percent,
            );
          } else alertProgress(`Updating to ${checked.latestVersion}...`, 0);
        },
      );
      try {
        await nativeUpdater.downloadAndInstall({
          channel,
          tag: checked.latestVersion,
        });
      } finally {
        await listener.remove();
      }
    },
  };
}

async function promptForUpdate(candidate: UpdateCandidate): Promise<void> {
  if (isUpdateReminderActive(candidate.version)) return;

  const conf = await alertConfirm(
    `${m.newVersion()}\n\n${appVer} → ${candidate.version}`,
  );
  if (conf) {
    clearUpdateReminder();
    try {
      alertProgress(`Updating to ${candidate.version}...`, 0);
      await candidate.install();
      alertClear();
    } catch (error) {
      alertClear();
      console.error("Failed to install application update:", error);
      void alertError(
        error instanceof Error
          ? `Failed to install update: ${error.message}`
          : `Failed to install update: ${String(error)}`,
      );
    }
    return;
  }

  const selected = await alertSelect(
    [
      m.remindIgnore(),
      m.remindLater1Day(),
      m.remindLater3Days(),
      m.remindLater5Days(),
      m.remindLater1Week(),
    ],
    m.remindLaterQuestion(),
  );

  switch (Number.parseInt(selected, 10)) {
    case 0:
      ignoreUpdate(candidate.version);
      break;
    case 1:
      setUpdateReminder(candidate.version, 1);
      break;
    case 2:
      setUpdateReminder(candidate.version, 3);
      break;
    case 3:
      setUpdateReminder(candidate.version, 5);
      break;
    case 4:
      setUpdateReminder(candidate.version, 7);
      break;
  }
}

async function checkRisuUpdateInternal(): Promise<void> {
  if (!isTauri && !isCapacitorAndroid) return;
  try {
    const channel = getUpdateChannel();
    const candidate = isTauri
      ? await getTauriUpdate(channel)
      : await getAndroidUpdate(channel);
    if (!candidate) return;
    try {
      if (channel === getUpdateChannel()) await promptForUpdate(candidate);
    } finally {
      await candidate.close?.();
    }
  } catch (error) {
    console.warn("Failed to check for application updates:", error);
  }
}

export function checkRisuUpdate(): Promise<void> {
  if (!activeUpdateCheck) {
    activeUpdateCheck = checkRisuUpdateInternal().finally(() => {
      activeUpdateCheck = null;
    });
  }

  return activeUpdateCheck;
}
