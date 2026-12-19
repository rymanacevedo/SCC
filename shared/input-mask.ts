export interface MaskChange {
  previous: string;
  next: string;
  cursor: number;
  inputType?: string;
  /** Whether text was selected before the edit; undefined when unknown. */
  hadSelection?: boolean;
}

export interface MaskEdit {
  value: string;
  cursor: number;
}

export interface InputMask {
  /** Formats a stored value for display, leaving one it can't format as stored. */
  format(value: string): string;
  /** Formats a value the server rejected without making it look valid. */
  formatRejected(value: string): string;
  edit(change: MaskChange): MaskEdit;
}
