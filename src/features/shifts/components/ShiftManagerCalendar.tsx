import type { ComponentProps } from 'react';

import { toMonth } from '../view-utils';
import { ShiftCalendar } from './ShiftCalendar';
import type { PublicationScopeProps } from './ShiftPublicationControls';
import { ShiftWorkflowStatus } from './ShiftWorkflowStatus';
import type { useShiftManagerController } from './useShiftManagerController';

type Props = {
  controller: ReturnType<typeof useShiftManagerController>;
  publicationProps: PublicationScopeProps;
  myInstructorId: string | null;
  focusedInstructor: ComponentProps<typeof ShiftCalendar>['focusedInstructor'];
  onClearInstructor: () => void;
  onDeselect: () => void;
  onSelectCell: ComponentProps<typeof ShiftCalendar>['onSelectCell'];
};

/** 月間カレンダーの表示に、希望・配置・公開の状況エリアと編集操作を接続する。 */
export function ShiftManagerCalendar({
  controller,
  publicationProps,
  myInstructorId,
  focusedInstructor,
  onClearInstructor,
  onSelectCell,
  onDeselect,
}: Props) {
  return (
    <ShiftCalendar
      workflowStatus={
        <ShiftWorkflowStatus controller={controller} publicationProps={publicationProps} />
      }
      month={controller.month}
      onMonthChange={(nextMonth) =>
        controller.requestNavigation({ type: 'month', nextMonth: toMonth(nextMonth) })
      }
      days={controller.days}
      activeShiftTypeId={controller.activeShiftTypeId}
      shiftByCell={controller.shiftByCell}
      assignmentsByDay={controller.assignmentsByDay}
      availabilities={controller.availabilities.data}
      availabilityFailed={controller.availabilities.isError}
      focusedInstructor={focusedInstructor}
      onClearInstructor={onClearInstructor}
      stagedCells={controller.stagedCells}
      selectedCell={controller.assignmentPanelOpened ? controller.selectedCell : null}
      myInstructorId={myInstructorId}
      onSelectCell={onSelectCell}
      onDeselect={onDeselect}
      autoAssignMode={controller.autoAssignMode}
      autoAssignDates={controller.autoAssignDates}
      onCancelAutoAssign={() => controller.setAutoAssignMode(false)}
      onToggleAutoAssignDate={(date) =>
        controller.setAutoAssignDates((current) => {
          const next = new Set(current);
          if (next.has(date)) {
            next.delete(date);
          } else {
            next.add(date);
          }
          return next;
        })
      }
      autoAssignUnsetCount={controller.autoAssignUnsetCount}
      autoAssignReplacedDateCount={controller.autoAssignReplacedDateCount}
      onSelectAutoAssignRange={controller.selectAutoAssignRange}
      onClearAutoAssignDates={controller.clearAutoAssignDates}
      onRunAutoAssign={controller.runAutoAssign}
      isAutoAssigning={controller.isAutoAssigning}
      canRunAutoAssign={controller.canRunAutoAssign}
      missingCertification={controller.activeShiftTypeMissingCertification}
      shortageByCell={controller.shortageByCell}
      compositionByDay={controller.compositionByDay}
      stagedRequirements={controller.stagedRequirements}
      requiredByDay={controller.requiredByDay}
      isAutoAssignSelectableDate={controller.isAutoAssignSelectableDate}
    />
  );
}
