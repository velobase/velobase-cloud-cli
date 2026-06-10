import { Command } from "commander";
import chalk from "chalk";
import { api } from "../api/client.js";
import type { DbAccessLimits, DbAccessMode, DbAccessResult } from "../api/types.js";
import { requireProject } from "../lib/require-project.js";
import { dim, fail, heading, info, label, success, warn } from "../lib/format.js";
import { handleError } from "../lib/error-handler.js";

type WriteOpts = {
  reason?: string;
  yes?: boolean;
};

type OutputOpts = {
  json?: boolean;
};

type PgOpts = WriteOpts & OutputOpts & {
  allowFullTable?: boolean;
};

type RedisCommandOpts = WriteOpts & OutputOpts & {
  write?: boolean;
};

function sqlFromParts(parts: string[]) {
  return parts.join(" ").trim();
}

function requireWriteConfirmation(opts: WriteOpts): boolean {
  if (!opts.reason || opts.reason.trim().length < 8) {
    fail("Write operations require --reason with at least 8 characters.");
    return false;
  }
  if (!opts.yes) {
    fail("Write operations require --yes.");
    info("Review the command, then rerun it with --yes if this is intentional.");
    return false;
  }
  return true;
}

async function runPostgres(sql: string, intent: DbAccessMode, opts: PgOpts) {
  const config = requireProject();
  const result = await api.post<DbAccessResult>(
    `/api/cli/projects/${config.projectId}/db/postgres/query`,
    {
      sql,
      intent,
      reason: opts.reason,
      allowFullTable: opts.allowFullTable,
    },
  );
  printDbResult(result, opts);
}

async function runRedis(
  command: string,
  args: string[],
  intent: DbAccessMode,
  opts: WriteOpts & OutputOpts,
) {
  const config = requireProject();
  const result = await api.post<DbAccessResult>(
    `/api/cli/projects/${config.projectId}/db/redis/command`,
    {
      command,
      args,
      intent,
      reason: opts.reason,
    },
  );
  printDbResult(result, opts);
}

function printDbResult(result: DbAccessResult, opts: OutputOpts) {
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  heading(`${result.target === "postgres" ? "PostgreSQL" : "Redis"} ${result.command}`);
  label("Mode", result.mode);
  label("Duration", `${result.durationMs}ms`);
  label("Output", `${result.outputBytes} bytes${result.truncated ? " (truncated)" : ""}`);
  console.log();
  if (result.output.trim()) {
    console.log(result.output.trimEnd());
  } else {
    info("Command completed with no output.");
  }
  if (result.truncated) {
    warn("Output was truncated by the Cloud API.");
  }
}

const pgQueryCmd = new Command("query")
  .description("Run a read-only PostgreSQL query")
  .argument("<sql...>", "SQL statement")
  .option("--json", "Print machine-readable JSON")
  .action(async (sqlParts: string[], opts: OutputOpts) => {
    try {
      const sql = sqlFromParts(sqlParts);
      await runPostgres(sql, "read", opts);
    } catch (err) {
      handleError(err);
    }
  });

const pgExecCmd = new Command("exec")
  .description("Run a limited PostgreSQL write statement")
  .argument("<sql...>", "INSERT, UPDATE, or DELETE statement")
  .requiredOption("--reason <reason>", "Why this live-data write is needed")
  .option("--yes", "Confirm the write operation")
  .option("--allow-full-table", "Allow UPDATE/DELETE without WHERE")
  .option("--json", "Print machine-readable JSON")
  .action(async (sqlParts: string[], opts: PgOpts) => {
    try {
      if (!requireWriteConfirmation(opts)) return process.exit(1);
      const sql = sqlFromParts(sqlParts);
      await runPostgres(sql, "write", opts);
      if (!opts.json) success("PostgreSQL write completed");
    } catch (err) {
      handleError(err);
    }
  });

const pgCommand = new Command("pg")
  .alias("postgres")
  .description("Inspect or repair project PostgreSQL data")
  .addCommand(pgQueryCmd)
  .addCommand(pgExecCmd);

const redisGetCmd = new Command("get")
  .description("Run Redis GET")
  .argument("<key>", "Redis key")
  .option("--json", "Print machine-readable JSON")
  .action(async (key: string, opts: OutputOpts) => {
    try {
      await runRedis("GET", [key], "read", opts);
    } catch (err) {
      handleError(err);
    }
  });

const redisSetCmd = new Command("set")
  .description("Run Redis SET")
  .argument("<key>", "Redis key")
  .argument("<value>", "Redis value")
  .option("--ttl <seconds>", "Set expiration with EX seconds")
  .requiredOption("--reason <reason>", "Why this live-data write is needed")
  .option("--yes", "Confirm the write operation")
  .option("--json", "Print machine-readable JSON")
  .action(async (key: string, value: string, opts: WriteOpts & OutputOpts & { ttl?: string }) => {
    try {
      if (!requireWriteConfirmation(opts)) return process.exit(1);
      const args = [key, value];
      if (opts.ttl) {
        const ttl = parseInt(opts.ttl, 10);
        if (!Number.isFinite(ttl) || ttl < 1) {
          fail("--ttl must be a positive integer.");
          return process.exit(1);
        }
        args.push("EX", String(ttl));
      }
      await runRedis("SET", args, "write", opts);
      if (!opts.json) success("Redis SET completed");
    } catch (err) {
      handleError(err);
    }
  });

const redisDelCmd = new Command("del")
  .description("Run Redis DEL")
  .argument("<keys...>", "Redis keys")
  .requiredOption("--reason <reason>", "Why this live-data write is needed")
  .option("--yes", "Confirm the write operation")
  .option("--json", "Print machine-readable JSON")
  .action(async (keys: string[], opts: WriteOpts & OutputOpts) => {
    try {
      if (!requireWriteConfirmation(opts)) return process.exit(1);
      await runRedis("DEL", keys, "write", opts);
      if (!opts.json) success("Redis DEL completed");
    } catch (err) {
      handleError(err);
    }
  });

const redisHGetCmd = new Command("hget")
  .description("Run Redis HGET")
  .argument("<key>", "Redis hash key")
  .argument("<field>", "Hash field")
  .option("--json", "Print machine-readable JSON")
  .action(async (key: string, field: string, opts: OutputOpts) => {
    try {
      await runRedis("HGET", [key, field], "read", opts);
    } catch (err) {
      handleError(err);
    }
  });

const redisHSetCmd = new Command("hset")
  .description("Run Redis HSET")
  .argument("<key>", "Redis hash key")
  .argument("<field>", "Hash field")
  .argument("<value>", "Hash value")
  .requiredOption("--reason <reason>", "Why this live-data write is needed")
  .option("--yes", "Confirm the write operation")
  .option("--json", "Print machine-readable JSON")
  .action(async (key: string, field: string, value: string, opts: WriteOpts & OutputOpts) => {
    try {
      if (!requireWriteConfirmation(opts)) return process.exit(1);
      await runRedis("HSET", [key, field, value], "write", opts);
      if (!opts.json) success("Redis HSET completed");
    } catch (err) {
      handleError(err);
    }
  });

const redisCommandCmd = new Command("command")
  .description("Run an allow-listed Redis command")
  .argument("<command>", "Redis command")
  .argument("[args...]", "Redis command arguments")
  .option("--write", "Mark the command as a write")
  .option("--reason <reason>", "Why this live-data write is needed")
  .option("--yes", "Confirm the write operation")
  .option("--json", "Print machine-readable JSON")
  .action(async (command: string, args: string[], opts: RedisCommandOpts) => {
    try {
      const intent: DbAccessMode = opts.write ? "write" : "read";
      if (intent === "write" && !requireWriteConfirmation(opts)) return process.exit(1);
      await runRedis(command, args, intent, opts);
    } catch (err) {
      handleError(err);
    }
  });

const redisCommand = new Command("redis")
  .description("Inspect or repair project Redis data")
  .addCommand(redisGetCmd)
  .addCommand(redisSetCmd)
  .addCommand(redisDelCmd)
  .addCommand(redisHGetCmd)
  .addCommand(redisHSetCmd)
  .addCommand(redisCommandCmd);

const limitsCmd = new Command("limits")
  .description("Show live database access limits")
  .option("--json", "Print machine-readable JSON")
  .action(async (opts: OutputOpts) => {
    try {
      const config = requireProject();
      const limits = await api.get<DbAccessLimits>(
        `/api/cli/projects/${config.projectId}/db/limits`,
      );

      if (opts.json) {
        console.log(JSON.stringify(limits, null, 2));
        return;
      }

      heading("Database Access Limits");
      label("Enabled", limits.enabled ? chalk.green("yes") : chalk.yellow("no"));
      label("Read", `${limits.rateLimits.read.perMinute}/min, ${limits.rateLimits.read.perDay}/day`);
      label("Write", `${limits.rateLimits.write.perMinute}/min, ${limits.rateLimits.write.perDay}/day`);
      label("Output", `${limits.output.maxBytes} bytes max`);
      console.log();
      dim(`PostgreSQL read: ${limits.postgres.allowedRead.join(", ")}`);
      dim(`PostgreSQL write: ${limits.postgres.allowedWrite.join(", ")}`);
      dim(`Redis read: ${limits.redis.allowedRead.join(", ")}`);
      dim(`Redis write: ${limits.redis.allowedWrite.join(", ")}`);
      dim(`Redis blocked: ${limits.redis.blocked.join(", ")}`);
    } catch (err) {
      handleError(err);
    }
  });

export const dbCommand = new Command("db")
  .description("Inspect and repair live project PostgreSQL/Redis data")
  .addCommand(pgCommand)
  .addCommand(redisCommand)
  .addCommand(limitsCmd);
