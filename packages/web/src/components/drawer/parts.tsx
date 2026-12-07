import { Button } from '@/components/ui/button';

export function DraftActions({
  dirty,
  canUndo = dirty,
  valid,
  submitText,
  onUndo,
}: {
  dirty: boolean;
  canUndo?: boolean;
  valid: boolean;
  submitText: string;
  onUndo: () => void;
}) {
  return (
    <div className="mt-1 flex items-center justify-end gap-3">
      {canUndo ? (
        <Button variant="link" onClick={onUndo}>
          撤销修改
        </Button>
      ) : null}
      <Button type="submit" variant="primary" className="px-4" disabled={!dirty || !valid}>
        {submitText}
      </Button>
    </div>
  );
}
