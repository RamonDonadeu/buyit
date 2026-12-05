import { useEffect, useReducer, useRef } from 'react';
import { api } from '@/lib/api';
import { copyMessage, copyReducer } from '@/lib/machines/copy-week';
import { Button } from './button';
import { ConfirmDialog } from './confirm-dialog';
import { Sheet } from './sheet';
import { Txt } from './text';
import { useToast } from './toast';

/** Long enough for the second tap of a double tap to still land on the sheet. */
const SHEET_AT_LEAST_MS = 400;

/** «Copiar semana anterior», with the question and the retry it may need. */
export function CopyWeek({
  householdId,
  monday,
  planned,
  onCopied,
}: {
  householdId: string;
  monday: string;
  /** The week on screen already has entries. */
  planned: boolean;
  onCopied: () => void;
}) {
  const toast = useToast();
  const [copy, dispatch] = useReducer(copyReducer, { status: 'idle' });
  const done = useRef(onCopied);
  done.current = onCopied;

  // Entering "copying" is what sends the request, so it is sent once per transition.
  const replace = copy.status === 'copying' ? copy.replace : null;
  const inSheet = copy.status === 'copying' && copy.inSheet;
  useEffect(() => {
    if (replace === null) return;
    const shown = new Promise((resolve) => setTimeout(resolve, inSheet ? SHEET_AT_LEAST_MS : 0));
    Promise.all([api.copyPreviousWeek(householdId, { week: monday, replace }), shown])
      .then(([result]) => {
        dispatch({ type: 'DONE' });
        toast(copyMessage(result), result.copied ? 'copy' : 'information-circle');
        done.current();
      })
      .catch(() => dispatch({ type: 'FAIL' }));
  }, [replace, inSheet, householdId, monday, toast]);

  const cancel = () => dispatch({ type: 'CANCEL' });

  return (
    <>
      <Button
        kind="soft"
        icon="copy-outline"
        label="Copiar semana anterior"
        busy={copy.status === 'copying'}
        onPress={() => dispatch({ type: 'START', planned })}
      />
      <Sheet
        visible={copy.status === 'choosing' || copy.status === 'failed' || inSheet}
        title={copy.status === 'failed' ? 'No se pudo copiar' : 'Esta semana ya tiene platos'}
        onClose={cancel}
      >
        {inSheet ? (
          <Button label="Copiando" busy />
        ) : copy.status === 'failed' ? (
          <>
            <Txt variant="caption">No se ha cambiado nada. Comprueba tu conexión.</Txt>
            <Button icon="refresh" label="Reintentar" onPress={() => dispatch({ type: 'RETRY' })} />
          </>
        ) : (
          <>
            <Button label="Rellenar solo los huecos vacíos" onPress={() => dispatch({ type: 'FILL' })} />
            <Button kind="danger" label="Reemplazar toda la semana" onPress={() => dispatch({ type: 'REPLACE' })} />
          </>
        )}
      </Sheet>
      <ConfirmDialog
        visible={copy.status === 'confirming'}
        title="¿Reemplazar la semana?"
        message="Se borrará lo planificado en esta semana y quedará solo la copia de la anterior."
        confirmLabel="Reemplazar"
        destructive
        onConfirm={() => dispatch({ type: 'CONFIRM' })}
        onCancel={cancel}
      />
    </>
  );
}
