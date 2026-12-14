import React from 'react';
import {
  closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors,
  type DragEndEvent, type Modifier,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from '@/lib/utils';

export type PickerDragHandle = Pick<ReturnType<typeof useSortable>, 'attributes' | 'listeners' | 'setActivatorNodeRef'>;

const restrictToVerticalRail: Modifier = ({ transform, draggingNodeRect, containerNodeRect }) => {
  let y = transform.y;
  if (draggingNodeRect && containerNodeRect) {
    const minY = containerNodeRect.top - draggingNodeRect.top;
    const maxY = containerNodeRect.bottom - draggingNodeRect.bottom;
    y = Math.min(Math.max(y, minY), maxY);
  }
  return { ...transform, x: 0, y };
};

function SortableItem({ id, children }: {
  id: string;
  children: (handle: PickerDragHandle) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('relative shrink-0', isDragging && 'z-30 opacity-80')}
    >
      {children({ attributes, listeners, setActivatorNodeRef })}
    </div>
  );
}

export function SortablePickerItems<T>({ items, idOf, onMove, rail, children }: {
  items: T[];
  idOf: (item: T) => string;
  onMove?: (from: T, to: T) => void;
  rail?: boolean;
  children: (item: T, index: number, handle?: PickerDragHandle) => React.ReactNode;
}) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    // Leave Enter for jumping to a provider or toggling its caption.
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], end: ['Space', 'Enter'], cancel: ['Escape'] },
    }),
  );
  if (!onMove) {
    return items.map((item, index) => <React.Fragment key={idOf(item)}>{children(item, index)}</React.Fragment>);
  }

  const ids = items.map(idOf);
  const finish = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from !== -1 && to !== -1) onMove(items[from], items[to]);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={rail ? [restrictToVerticalRail] : undefined}
      onDragEnd={finish}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {items.map((item, index) => (
          <SortableItem key={ids[index]} id={ids[index]}>
            {(handle) => children(item, index, handle)}
          </SortableItem>
        ))}
      </SortableContext>
    </DndContext>
  );
}
