
/**
 * Database schema version expected by the application.
 * Version 2 adds weekly_xp and monthly_xp to user_levels and their indexes.
 */

const parsedVersion = Number.parseInt(
  process.env.SCHEMA_VERSION || '2',
  10
);

export const EXPECTED_SCHEMA_VERSION =
  Number.isInteger(parsedVersion) && parsedVersion >= 2
    ? parsedVersion
    : 2;

const suppliedLabel = process.env.SCHEMA_VERSION_LABEL;

const suppliedLabelMatchesVersion =
  suppliedLabel &&
  (
    EXPECTED_SCHEMA_VERSION !== 2 ||
    !/^baseline-v1$/i.test(suppliedLabel)
  );

export const EXPECTED_SCHEMA_LABEL = suppliedLabelMatchesVersion
  ? suppliedLabel
  : `leveling-period-xp-v${EXPECTED_SCHEMA_VERSION}`;
