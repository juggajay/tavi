export type Piece = { id: string; mark: string; length: number; width: number; thickness: number; material: string; grain: "length" | "width" | "none" };
export type Stock = { id: string; length: number; width: number; thickness: number; material: string; count: number; offcut: boolean; grain: "length" | "width" | "none" };
export type CuttingInput = { mode: "lengths" | "sheets"; pieces: Piece[]; onHand: Stock[]; buy: Stock[]; blade: number; trim: number; allowTurning: boolean };
export type Rect = { x: number; y: number; length: number; width: number };
export type CutNode = Rect & { piece?: string; split?: { axis: "x" | "y"; at: number; first: CutNode; second?: CutNode } };
export type Placement = Rect & { id: string; turned: boolean };
export type Board = { stock: Stock; source: "hand" | "buy"; number: number; trim: number; tree: CutNode; pieces: Placement[] };
export type Layout = { aim: string; claim: "a good layout" | "fewest possible"; boards: Board[]; offcuts: (Rect & { board: number; material: string; thickness: number; grain: Stock["grain"] })[]; bought: { stock: string; count: number }[]; wastePercent: number; setups: number; order: string[] };
