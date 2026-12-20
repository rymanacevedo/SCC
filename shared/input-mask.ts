export interface MaskChange {
  previous: string;
  next: string;
  cursor: number;
  inputType?: string;
  hadSelection?: boolean;
}

export interface MaskEdit {
  value: string;
  cursor: number;
}

export interface InputMask {
  format(value: string): string;
  formatRejected(value: string): string;
  edit(change: MaskChange): MaskEdit;
}
