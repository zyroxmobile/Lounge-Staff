/**
 * Database schema version expected by the application.
 *
 * Version 2 adds weekly/monthly XP.
 * Version 3 adds persistent reaction-received and voice-time statistics.
 * Version 4 introduces the new economy account foundation.
 */

const parsedVersion = Number.parseInt(
  process.env.SCHEMA_VERSION || '4',
  10
);

export const EXPECTED_SCHEMA_VERSION =
  Number.isInteger(parsedVersion) && parsedVersion >= 4
    ? parsedVersion
    : 4;

const suppliedLabel = process.env.SCHEMA_VERSION_LABEL;

const suppliedLabelMatchesVersion =
  suppliedLabel &&
  (EXPECTED_SCHEMA_VERSION !== 4 || !/^baseline-v1$/i.test(suppliedLabel));

export const EXPECTED_SCHEMA_LABEL = suppliedLabelMatchesVersion
  ? suppliedLabel
  : `economy-accounts-v${EXPECTED_SCHEMA_VERSION}`;
