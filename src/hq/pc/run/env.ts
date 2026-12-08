// What a program Tavi starts on his PC is given: Windows PowerShell by its full path (the same path files/drivers.ts
// powershellExe gives), and only the usual Windows settings from the environment, never Tavi's own keys. Shared by
// pc_run and the screen helper (and through it every program pc_open starts). Kept free of other imports, so the
// helper's driver stays light.
import path from "node:path";
import type { Env } from "../files/drivers.js";

/** Windows PowerShell 5.1 by its full path in the Windows folder (never found through PATH). */
export const powershellPath = (env: Env = process.env) => path.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/** Only the usual Windows settings reach a command: never Tavi's own keys or settings from its environment. */
const KEEP = /^(SystemRoot|SystemDrive|windir|ComSpec|PATH|PATHEXT|TEMP|TMP|USERPROFILE|USERNAME|USERDOMAIN|USERDOMAIN_ROAMINGPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramFiles\(x86\)|CommonProgramW6432|PUBLIC|ALLUSERSPROFILE|COMPUTERNAME|LOGONSERVER|SESSIONNAME|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|PROCESSOR_IDENTIFIER|PROCESSOR_LEVEL|PROCESSOR_REVISION|DriverData|OneDrive|OneDriveConsumer|OneDriveCommercial)$/i;
export const commandEnv = (env: Env): Record<string, string> => Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => KEEP.test(e[0]) && typeof e[1] === "string"));
