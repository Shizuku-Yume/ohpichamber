export type TableCellInput = { row: number; column: number; input: string };

export type TableEditing = {
  canEdit: (row: number, column: number) => boolean;
  inputOf: (row: number, column: number) => string;
  commit: (cells: TableCellInput[]) => void;
  undo: () => void;
  redo: () => void;
  structure?: TableStructure;
};

export type TableStructure = {
  insertRow: (row: number) => void;
  deleteRow: (row: number) => void;
  insertColumn: (column: number) => void;
  deleteColumn: (column: number) => void;
};
