/**
 * Database schema version expected by the application.
 *
 * Version 2 adds weekly/monthly XP.
 * Version 3 adds persistent reaction-received and voice-time statistics.
 * Version 4 introduces the new economy account foundation.
 * Version 5 introduces normalized, persistent economy inventory ownership.
 */

const parsedVersion = Number.parseInt(
    process.env.SCHEMA_VERSION || '5',
    10
);

export const EXPECTED_SCHEMA_VERSION =
    Number.isInteger(parsedVersion) && parsedVersion >= 5
        ? parsedVersion
        : 5;

const suppliedLabel = process.env.SCHEMA_VERSION_LABEL;

const suppliedLabelMatchesVersion =
    suppliedLabel &&
    !/^baseline-v1$/i.test(suppliedLabel) &&
    !/^economy-accounts-v[1-4]$/i.test(suppliedLabel);

export const EXPECTED_SCHEMA_LABEL = suppliedLabelMatchesVersion
    ? suppliedLabel
    : `economy-inventory-v${EXPECTED_SCHEMA_VERSION}`;
