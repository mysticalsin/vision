# Feature Specification: Settings delete focus

**Feature Branch**: `fix/settings-delete-focus`

**Created**: 2026-11-20

**Status**: Draft

**Input**: Backlog row VISION-SETTINGS-DELETE-FOCUS (Inspector #20 F1). After a confirmed delete in a Settings list, keyboard focus drops to the page body.

## Clarifications

- The row lists are Customers, service lines (and the same list for offers and use cases), Not a customer, sign-in domains, and roles. Roles are the Access list. Offers and use cases are the same list component as service lines.
- Connection cards and the allowlist are out of this change. The allowlist removes a row without a confirm dialog.
- No new words on the screen. The control that takes focus is one that is already there.
- Cancel and Escape return focus to the control that opened the dialog.

## User Scenarios & Testing

### User Story 1 - Stay on the list after a delete (Priority: P1)

A keyboard or screen-reader user deletes a row from a Settings list. Focus moves to the same kind of control on the next row. If the deleted row was last, focus moves to that control on the previous row. If the list is now empty, focus moves to the list's add button when that button can take focus, otherwise to the list heading.

**Why this priority**: Without a landing place, the user has to start from the top of the page.

**Independent Test**: Open a list with synthetic rows, confirm a delete from the middle, the end, and from a one-row list, and read `document.activeElement`.

**Acceptance Scenarios**:

1. **Given** three rows, **When** the middle row's delete is confirmed, **Then** focus is on the next row's matching control.
2. **Given** three rows, **When** the last row's delete is confirmed, **Then** focus is on the previous row's matching control.
3. **Given** one row, **When** its delete is confirmed, **Then** focus is on the add button, or on the list heading when the add button cannot take focus.
4. **Given** a service line that videos still use, **When** remove is confirmed and the row stays as inactive, **Then** focus returns to the control that opened the dialog.

### User Story 2 - Leave the dialog without losing the row (Priority: P1)

Cancel and Escape close the dialog and put focus back on the control that opened it. The row stays.

**Why this priority**: The dialog already promises that. A delete fix must not take it away.

**Independent Test**: Open the dialog from a row, press Cancel, then open it again and press Escape.

**Acceptance Scenarios**:

1. **Given** the dialog is open, **When** Cancel is pressed, **Then** focus is on the control that opened it.
2. **Given** the dialog is open, **When** Escape is pressed, **Then** focus is on the control that opened it.

## Requirements

### Functional Requirements

- **FR-001**: Each Settings row list above uses one shared focus helper. The choice of the next control is not reimplemented per tab.
- **FR-002**: The matching control is the delete or remove button on that row.
- **FR-003**: An add button that is disabled cannot take focus. The list heading takes it instead.
- **FR-004**: The screen gains no new text.

### Key Entities

- **Row list**: An ordered set of rows, each with one delete or remove control, plus an add button and a heading.

## Success Criteria

- **SC-001**: After a confirmed delete, focus is on the next matching control, the previous one when the row was last, or the add button or heading when the list is empty.
- **SC-002**: Cancel and Escape return focus to the opener.
- **SC-003**: The same helper serves every row list named above.

## Assumptions

- Synthetic names only. No live service, no production database, no deploy.
- The helper does not change what a delete removes. A service line that videos use still becomes inactive and stays on the list.
