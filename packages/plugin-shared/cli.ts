export interface ParsedCliArgs<TCommand extends string> {
  command?: TCommand;
  flags: Record<string, string | boolean>;
}

export function parsePluginCliArgs<TCommand extends string>(
  argv: string[],
  options: {
    cliName: string;
    booleanFlags: ReadonlySet<string>;
    commandAllowedFlags: Readonly<Record<TCommand, readonly string[]>>;
  }
): ParsedCliArgs<TCommand> {
  const knownFlags = new Set(Object.values<readonly string[]>(options.commandAllowedFlags).flat());
  const isCommand = (value: string): value is TCommand => Object.hasOwn(options.commandAllowedFlags, value);
  const flags: Record<string, string | boolean> = {};
  let command: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (token === '-h') {
      if ('help' in flags) {
        throw new Error('Duplicate option --help');
      }
      flags.help = true;
      continue;
    }
    if (token === '--') {
      throw new Error('Unexpected "--" delimiter; positional arguments are not supported.');
    }
    if (token.startsWith('-') && !token.startsWith('--')) {
      throw new Error(`Unknown option "${token}". Use full "--" flags or run "${options.cliName} help".`);
    }
    if (!token.startsWith('--')) {
      if (command === undefined) {
        command = token;
        continue;
      }
      throw new Error(`Unexpected positional argument "${token}" for command "${command}".`);
    }

    const eqIdx = token.indexOf('=');
    const key = eqIdx > 2 ? token.slice(2, eqIdx) : token.slice(2);
    if (!key) {
      throw new Error(`Invalid empty option "${token}".`);
    }
    if (!knownFlags.has(key)) {
      throw new Error(`Unknown option --${key}. Run "${options.cliName} help" for valid options.`);
    }
    if (key in flags) {
      throw new Error(`Duplicate option --${key}. Specify each option at most once.`);
    }

    if (options.booleanFlags.has(key)) {
      if (eqIdx > 2) {
        const rawVal = token.slice(eqIdx + 1).trim().toLowerCase();
        if (rawVal === 'true') {
          flags[key] = true;
        } else if (rawVal === 'false') {
          flags[key] = false;
        } else {
          throw new Error(`Invalid boolean value "${token.slice(eqIdx + 1)}" for option --${key}. Expected true or false.`);
        }
      } else {
        flags[key] = true;
      }
      continue;
    }

    if (eqIdx > 2) {
      const value = token.slice(eqIdx + 1);
      if (!value.trim()) {
        throw new Error(`Missing value for option --${key}`);
      }
      flags[key] = value;
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('-') || !next.trim()) {
      throw new Error(`Missing value for option --${key}`);
    }
    flags[key] = next;
    i += 1;
  }

  if (command !== undefined && !isCommand(command)) {
    throw new Error(`Unknown command "${command}". Run "${options.cliName} help" for usage.`);
  }

  if (command === undefined) {
    const unknownTopLevel = Object.keys(flags).filter((k) => k !== 'help');
    if (unknownTopLevel.length > 0) {
      throw new Error(
        `Missing command before option --${unknownTopLevel[0]}. Run "${options.cliName} help" for usage.`
      );
    }
    if ('help' in flags && flags.help === false) {
      throw new Error(`Missing command with --help=false. Run "${options.cliName} help" for usage.`);
    }
    return { command, flags };
  }

  const allowed = options.commandAllowedFlags[command];
  for (const key of Object.keys(flags)) {
    if (!allowed.includes(key)) {
      throw new Error(
        `Option --${key} is not valid for command "${command}". Run "${options.cliName} help" for usage.`
      );
    }
  }

  if (command === 'build' && 'output' in flags && 'output-dir' in flags) {
    throw new Error('Conflicting options --output and --output-dir cannot be combined.');
  }

  return { command, flags };
}

export function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}
