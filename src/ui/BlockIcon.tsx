import { stateOf } from '../core/blocks';
import { editor } from '../editor/editor';
import { useEditor } from '../editor/store';
import { blockColor } from '../render/assets';

/** A block's picture from the icon sheet, or a colour swatch until the sheet has it. */
export function BlockIcon({ block, id, size = 32 }: { block?: string; id?: number; size?: number }) {
  const done = useEditor((s) => s.icons.done);
  const name = block ?? (id !== undefined ? stateOf(id).block : '');
  const sheet = editor.icons;
  const cell = sheet?.cell(name);
  if (sheet && cell && cell[1] * sheet.columns + cell[0] < done) {
    return (
      <i
        className="block-icon"
        style={{
          width: size,
          height: size,
          backgroundSize: `${sheet.columns * size}px ${sheet.rows * size}px`,
          backgroundPosition: `-${cell[0] * size}px -${cell[1] * size}px`,
        }}
      />
    );
  }
  const color = blockColor(name);
  const inner = Math.round(size * 0.72);
  return <i className="block-swatch" style={{ width: inner, height: inner, background: `#${color.toString(16).padStart(6, '0')}` }} />;
}
