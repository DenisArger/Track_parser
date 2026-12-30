import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  listings: {} as Record<string, unknown[]>,
}));

vi.mock("basic-ftp", () => ({
  Client: class {
    async access() {}
    async list(dir: string) {
      return mockState.listings[dir] ?? [];
    }
    close() {}
  },
}));

import { buildCatalogsOverFtp } from "./ftpSource";

const entry = (name: string, isDirectory: boolean) => ({
  name,
  isFile: !isDirectory,
  isDirectory,
});

const ftpConfig = {
  host: "localhost",
  port: 21,
  user: "u",
  password: "p",
  remotePath: "/Server_1",
};

describe("buildCatalogsOverFtp previous month", () => {
  beforeEach(() => {
    mockState.listings = {
      "/Server_1": [
        entry("ODB_Podcast_12", true),
        entry("ODB_Podcast_01", true),
      ],
      "/Server_1/ODB_Podcast_12": [
        entry("2026-12-27 Хлеб Наш Насущный - Сегодняшнее чтение.mp3", false),
      ],
      "/Server_1/ODB_Podcast_01": [
        entry("2027-01-02 Хлеб Наш Насущный - Сегодняшнее чтение.mp3", false),
      ],
    };
  });

  it("берёт декабрь 2026 для января 2027 и сохраняет папку в пути", async () => {
    const results = await buildCatalogsOverFtp(ftpConfig, {
      month: 1,
      year: 2027,
      includePrevMonthDays: 5,
    });
    const odp = results.find((r) => r.profile.id === "odp")!;

    expect(odp.entries.map((e) => e.dateYmd)).toEqual([
      "2026-12-27",
      "2027-01-02",
    ]);
    expect(odp.entries[0].originalPath).toBe(
      "ODB_Podcast_12/2026-12-27 Хлеб Наш Насущный - Сегодняшнее чтение.mp3",
    );
  });
});