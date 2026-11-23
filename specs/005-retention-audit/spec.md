# Feature Specification: Retention run audit and declined tracking

**Feature Branch**: `cursor/vision-retention-audit-f11`

**Created**: 2026-11-19

**Status**: Draft

**Input**: User description: "Record one count-only audit of each retention run. Say on Privacy and security that buyer room data older than 90 days is purged daily at 00:00 BRT (03:00 UTC), and show the last run or an honest empty state. Label a buyer who declined tracking instead of leaving the figures blank."

## Clarifications

### Session 2026-11-19

- **Q: Where is the run recorded?** → A: One row in the audit log that already exists. No new table. The row holds the start time, the end time, the outcome (`ok` or the error class), and purged row counts per table. It does not hold row bodies, addresses, or ids.
- **Q: What does the notice say?** → A: Buyer room data older than 90 days is purged by a daily scheduled job at 00:00 BRT (03:00 UTC). The same screen shows the last recorded run, or says that none is recorded yet.
- **Q: What replaces the blank figures?** → A: The words "Declined tracking" on that buyer's row.

## User Scenarios & Testing

### User Story 1 - Proof the purge ran (Priority: P1)

After the daily purge, an administrator can see that it finished, when it started and ended, whether it finished or which error class stopped it, and how many rows each table lost. One run writes one record. A failed run still writes that record. The record does not name a buyer.

**Why this priority**: Without a record, a finished purge and a missed purge look the same.

**Independent Test**: Run the purge against synthetic rows, including a run that fails, and read the single audit row.

**Acceptance Scenarios**:

1. **Given** rows old enough to purge, **When** the daily job finishes, **Then** one audit row records the start, the end, the outcome `ok`, and the purged count for each table.
2. **Given** a table delete that fails, **When** the job stops, **Then** the audit row's outcome is the error class and the row does not contain the failed statement's text, an address, or an id.
3. **Given** two buyers whose room data is purged, **When** the job finishes, **Then** there is still one audit row, not one per buyer.

### User Story 2 - The notice matches the job (Priority: P1)

Privacy and security no longer says the 90-day buyer purge is not automated. It says buyer room data older than 90 days is purged by a daily scheduled job at 00:00 BRT (03:00 UTC). It shows the last recorded run, or says that no run is recorded yet.

**Why this priority**: The job already runs. The notice currently denies that.

**Independent Test**: Open the retention part with no audit row, then with one synthetic run.

**Acceptance Scenarios**:

1. **Given** no recorded run, **When** an administrator opens Retention, **Then** the page states the daily job and that no run is recorded yet.
2. **Given** one recorded run, **When** they open Retention, **Then** the page shows that run's start, end, outcome, and purged counts, and no address or id.

### User Story 3 - Declined tracking is named (Priority: P2)

On a screening's viewer list, a buyer who declined tracking is labelled "Declined tracking". The figure cells are not a row of dashes with no words.

**Why this priority**: A dash can be read as zero or as missing. The choice was to decline.

**Independent Test**: Open a screening whose only buyer declined tracking, in light, dark, and at 375 px wide.

**Acceptance Scenarios**:

1. **Given** a buyer who declined tracking, **When** an administrator opens the screening, **Then** that row says "Declined tracking" and does not fill the figures with dashes.

### Edge Cases

- A run that purges nothing still writes one row, with zero counts, and the page says nothing was purged.
- A recorded row that is missing a time, an outcome, or a count is not shown as a run. The page uses the empty state.
- A buyer who allowed tracking still shows their figures.
- The page does not widen past a 375 px window.

## Requirements

### Functional Requirements

- **FR-001**: Each retention run writes one audit row after it finishes or fails.
- **FR-002**: The row stores the start time, the end time, the outcome, and a purged count per table. The outcome is `ok` or an error class name.
- **FR-003**: The row does not store row bodies, addresses, or ids.
- **FR-004**: Two buyers purged in one run produce one row.
- **FR-005**: The retention notice states that buyer room data older than 90 days is purged by a daily scheduled job at 00:00 BRT (03:00 UTC).
- **FR-006**: The same screen shows the last recorded run, or says that no run is recorded yet.
- **FR-007**: A buyer who declined tracking is labelled "Declined tracking" on the screening viewer list.

### Key Entities

- **Retention run**: One execution of the daily purge. Times, outcome, and counts only.
- **Declined buyer**: A viewer whose current choice is not to be tracked. The row stays. The figures do not.

## Success Criteria

### Measurable Outcomes

- **SC-001**: A successful run and a failed run each leave one audit row, and a two-buyer run does not leave two.
- **SC-002**: The retention screen quotes the daily job and shows the last run or the empty state.
- **SC-003**: The declined row is readable at 375 px without the page scrolling sideways.

## Assumptions

- The audit log that already stores staff actions can store this row. No new table.
- The daily job remains the one that already runs at 03:00 UTC. This feature does not add a schedule.
- "Declined tracking" is the label. The figures stay off the row because that buyer refused them.
