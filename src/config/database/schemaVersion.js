/**
 * Database schema version expected by the application.
 * Version 2 adds weekly/monthly XP.
 * Version 3 adds persistent reaction-received and voice-time statistics.
 */

const parsedVersion = Number.parseInt(
  process.env.SCHEMA_VERSION || '3',
  10
);

export const EXPECTED_SCHEMA_VERSION =
  Number.isInteger(parsedVersion) && parsedVersion >= 3
    ? parsedVersion
    : 3;

const suppliedLabel = process.env.SCHEMA_VERSION_LABEL;

const suppliedLabelMatchesVersion =
  suppliedLabel &&
  (EXPECTED_SCHEMA_VERSION !== 3 || !/^baseline-v1$/i.test(suppliedLabel));

export const EXPECTED_SCHEMA_LABEL = suppliedLabelMatchesVersion
  ? suppliedLabel
  : `leveling-activity-stats-v${EXPECTED_SCHEMA_VERSION}`;
