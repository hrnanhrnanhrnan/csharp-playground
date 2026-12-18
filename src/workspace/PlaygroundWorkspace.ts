import path from "node:path";
import { constants, existsSync, lstatSync, realpathSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dotnet, findDotnet, sdkTargets } from "../worker/dotnet";

export function samePath(a: string, b: string) {
  const key = (p: string) =>
    process.platform === "win32"
      ? path.resolve(p).toLowerCase()
      : path.resolve(p);
  return key(a) === key(b);
}

export class PlaygroundWorkspace {
  readonly program: string;
  private marker: string;
  private ticket: string;
  constructor(
    readonly folder: string,
    private resources: string,
    storage: string
  ) {
    this.program = path.join(folder, "Program.cs");
    this.marker = path.join(folder, ".playground");
    this.ticket = path.join(storage, "open-playground.json");
  }
  valid() {
    try {
      return (
        lstatSync(this.marker).isFile() &&
        lstatSync(this.program).isFile() &&
        !lstatSync(this.folder).isSymbolicLink()
      );
    } catch {
      return false;
    }
  }
  async create(
    target: number | undefined,
    confirm: () => Promise<boolean>,
    allowed: () => boolean
  ) {
    if (existsSync(this.folder) && lstatSync(this.folder).isSymbolicLink()) {
      throw Error("Playground folder must not be a symbolic link.");
    }
    await mkdir(this.folder, { recursive: true });
    const files = await readdir(this.folder);
    const reset = files.length > 0;
    if (reset && !(await confirm())) {
      return false;
    }
    if (!allowed()) {
      return false;
    }
    if (!files.some((f) => f.toLowerCase().endsWith(".csproj"))) {
      const exe = findDotnet();
      const available = sdkTargets(
        await dotnet(exe, ["--list-sdks"], this.folder)
      );
      const major = target ?? available[0];
      if (!major || !available.includes(major)) {
        throw Error(
          "Install " +
            (target ? ".NET SDK " + target : "a .NET SDK") +
            " or change csharp-playground.dotnetVersion."
        );
      }
      const temp = await mkdtemp(
        path.join(path.dirname(this.folder), "template-")
      );
      try {
        await dotnet(
          exe,
          [
            "new",
            "console",
            "--no-restore",
            "--name",
            "playground",
            "--framework",
            "net" + major + ".0",
            "--output",
            temp
          ],
          temp
        );
        if (!allowed()) {
          return false;
        }
        await copyFile(
          path.join(temp, "playground.csproj"),
          path.join(this.folder, "playground.csproj"),
          constants.COPYFILE_EXCL
        );
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
    if (!allowed()) {
      return false;
    }
    if (!existsSync(this.marker)) {
      await copyFile(
        path.join(this.resources, ".playground"),
        this.marker,
        constants.COPYFILE_EXCL
      );
    }
    if (existsSync(this.program) && !lstatSync(this.program).isFile()) {
      throw Error("Program.cs must be a regular file.");
    }
    const welcome = await readFile(
      path.join(this.resources, "WelcomeMessage.cs")
    );
    if (!allowed()) {
      return false;
    }
    if (
      reset &&
      files.some((f) => samePath(path.join(this.folder, f), this.program))
    ) {
      const staging = this.program + "." + randomUUID();
      await writeFile(staging, welcome, { flag: "wx" });
      await rename(staging, this.program);
    } else {
      await writeFile(this.program, welcome, { flag: "wx" });
    }
    return true;
  }
  async handoff() {
    await mkdir(path.dirname(this.ticket), { recursive: true });
    const temp = this.ticket + "." + randomUUID();
    await writeFile(
      temp,
      JSON.stringify({
        folder: realpathSync(this.folder),
        expires: Date.now() + 60000
      }),
      { flag: "wx" }
    );
    await rename(temp, this.ticket);
  }
  async claim() {
    if (!this.valid()) {
      return false;
    }
    const claimed = this.ticket + "." + randomUUID();
    try {
      await rename(this.ticket, claimed);
    } catch {
      return false;
    }
    try {
      const data = JSON.parse(await readFile(claimed, "utf8"));
      return (
        Number.isSafeInteger(data.expires) &&
        data.expires > Date.now() &&
        data.expires <= Date.now() + 60000 &&
        samePath(data.folder, realpathSync(this.folder))
      );
    } catch {
      return false;
    } finally {
      await rm(claimed, { force: true });
    }
  }
}
