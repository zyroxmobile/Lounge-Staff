/**
 * Schema v6 adds:
 * - Five-tier employment definitions and member employment records.
 * - Persistent work history.
 * - Economy Level progression.
 * - Objective definitions and member objective progress.
 *
 * Earlier schema versions remain supported through the repository's
 * non-destructive CREATE TABLE IF NOT EXISTS migration statements.
 */

const parsedVersion = Number.parseInt(process.env.SCHEMA_VERSION || '6', 10);

export const EXPECTED_SCHEMA_VERSION =
    Number.isInteger(parsedVersion) && parsedVersion >= 6
        ? parsedVersion
        : 6;

const suppliedLabel = process.env.SCHEMA_VERSION_LABEL;

export const EXPECTED_SCHEMA_LABEL =
    suppliedLabel &&
    !/^baseline-v1$/i.test(suppliedLabel) &&
    !/^economy-(accounts|inventory)-v[1-5]$/i.test(suppliedLabel)
        ? suppliedLabel
        : `economy-employment-progression-v${EXPECTED_SCHEMA_VERSION}`;
