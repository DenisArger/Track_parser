/**
 * Работа с каталогами поверх FTP: чтение списков файлов и отправка готовых M3U.
 *
 * Используется вкладкой «Месячные рубрики» — Next.js-сервер по FTP читает
 * папку /Server_1, парсит имена треков движком и отправляет собранные
 * плейлисты обратно на сервер существующим FTP-клиентом.
 */

import { Client } from "basic-ftp";
import path from "path";
import { FtpConfig } from "@/types/track";
import { CATALOGS, CatalogProfile } from "./catalogs";
import {
  buildCatalogPlaylistFromFiles,
  CatalogResult,
  resolveCatalogFolderName,
  TargetMonth,
} from "./playlistBuilder";

const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|aac|flac)$/i;

export interface RemoteCatalog {
  profile: CatalogProfile;
  folderLabel: string | null;
  files: string[];
  resolvePath?: (fileName: string) => string;
}

async function connect(ftpConfig: FtpConfig): Promise<Client> {
  const client = new Client();
  await client.access({
    host: ftpConfig.host,
    port: ftpConfig.port || 21,
    user: ftpConfig.user,
    password: ftpConfig.password,
    secure: ftpConfig.secure,
  });
  return client;
}

async function listAll(client: Client, dir: string) {
  return client.list(dir);
}

async function listDir(client: Client, dir: string): Promise<string[]> {
  const infos = await client.list(dir);
  return infos
    .filter((i) => i.isFile && AUDIO_EXT.test(i.name))
    .map((i) => i.name);
}

export async function fetchCatalogs(
  ftpConfig: FtpConfig,
  target: TargetMonth,
): Promise<RemoteCatalog[]> {
  let root = (ftpConfig.remotePath || "").replace(/\/+$/, "") || "/";
  const client = await connect(ftpConfig);
  try {
    const all = await listAll(client, root);
    const dirNames = all.filter((i) => i.isDirectory).map((i) => i.name);

    // Fallback: если в корне нет подкаталогов — пробуем родительский каталог
    let effectiveDirNames = dirNames;
    let effectiveRoot = root;
    if (dirNames.length === 0 && root !== "/") {
      const parentRoot = path.posix.dirname(root);
      if (parentRoot !== root) {
        const parentAll = await listAll(client, parentRoot);
        const parentDirs = parentAll.filter((i) => i.isDirectory).map((i) => i.name);
        if (parentDirs.length > 0) {
          effectiveDirNames = parentDirs;
          effectiveRoot = parentRoot;
        }
      }
    }

    const allNames = all.map((i) => i.name);
    const base = effectiveRoot.replace(/\/+$/, "");
    const resolvePath = (folder: string, fileName: string) => {
      const rel = folder.startsWith(base)
        ? folder.slice(base.length).replace(/^\/+/, "")
        : folder.replace(/^\/+/, "");
      return `${rel}/${fileName}`;
    };
    const result: RemoteCatalog[] = [];
    for (const profile of CATALOGS) {
      const folderName =
        resolveCatalogFolderName(effectiveDirNames, profile, target) ??
        resolveCatalogFolderName(allNames, profile, target);
      if (!folderName) {
        result.push({ profile, folderLabel: null, files: [] });
        continue;
      }
      const folderPath = `${effectiveRoot}/${folderName}`.replace(/\/+/g, "/");
      const files = await listDir(client, folderPath);
      result.push({ profile, folderLabel: folderPath, files, resolvePath: (f) => resolvePath(folderPath, f) });
    }
    return result;
  } finally {
    client.close();
  }
}

export async function buildCatalogsOverFtp(
  ftpConfig: FtpConfig,
  target: TargetMonth,
): Promise<CatalogResult[]> {
  const remote = await fetchCatalogs(ftpConfig, target);
  const results = remote.map((rc) =>
    buildCatalogPlaylistFromFiles(
      rc.files,
      rc.folderLabel,
      rc.profile,
      target,
      rc.resolvePath,
    ),
  );

  const odp = results.find((r) => r.profile.id === "odp");
  if (odp) {
    const cur = remote.find((r) => r.profile.id === "odp");
    console.log("[MonthlyRubrics][odp] current folder:", cur?.folderLabel, "files:", cur?.files.length, "entries:", odp.entries.length);
  }

  const includePrev = target.includePrevMonthDays ?? 0;
  if (includePrev <= 0) {
    console.log("[MonthlyRubrics] includePrev = 0, previous month not fetched");
  } else {
    const prevTarget: TargetMonth = {
      month: target.month === 1 ? 12 : target.month - 1,
      year: target.month === 1 ? target.year - 1 : target.year,
      day: 1,
      includePrevMonthDays: includePrev,
    };
    console.log("[MonthlyRubrics] includePrev target:", target, "prevTarget:", prevTarget);
    const prevRemote = await fetchCatalogs(ftpConfig, prevTarget);
    for (let i = 0; i < results.length; i++) {
      const rc = prevRemote[i];
      if (!rc) continue;
      if (rc.profile.id === "odp") {
        console.log("[MonthlyRubrics][odp] prev folder:", rc.folderLabel, "files:", rc.files.length);
      }
      if (!rc.files.length) continue;
      const prevRes = buildCatalogPlaylistFromFiles(
        rc.files,
        rc.folderLabel,
        rc.profile,
        target,
        rc.resolvePath,
      );
      if (rc.profile.id === "odp") {
        console.log("[MonthlyRubrics][odp] prev entries:", prevRes.entries.length, "otherMonths:", prevRes.otherMonths);
        for (const e of prevRes.entries.slice(0, 10)) {
          console.log("[MonthlyRubrics][odp] prev entry:", e.dateYmd, e.title);
        }
      }
      results[i].entries = [...results[i].entries, ...prevRes.entries].sort((a, b) =>
        a.dateYmd.localeCompare(b.dateYmd),
      );
      results[i].unmatched.push(...prevRes.unmatched);
      results[i].otherMonths += prevRes.otherMonths;
      if (rc.profile.id === "odp") {
        console.log("[MonthlyRubrics][odp] merged entries:", results[i].entries.length);
      }
    }
  }

  return results;
}
