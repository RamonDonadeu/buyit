import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { api, type Recipe } from '@/lib/api';
import { EXCLUDED_TEXT, notCounted, type CostLine, type RecipeCost } from '@/lib/machines/cost';
import { formatQuantity } from '@/lib/machines/recipe-form';
import { resourceData } from '@/lib/machines/resource';
import type { Candidate } from '@/lib/machines/review';
import { useReloadOnReturn } from '@/lib/use-reload-on-return';
import { useResource } from '@/lib/use-resource';
import { Button } from './button';
import { ProductPicker } from './product-picker';
import { RetryButton } from './retry-button';
import { Txt } from './text';
import { useToast } from './toast';
import { colors, euro, fonts, radius, shadow } from './theme';

/** The recipe's estimated cost, with a breakdown from which the products can be changed. */
export function RecipeCostCard({ recipe }: { recipe: Recipe }) {
  const toast = useToast();
  // What the estimate depends on in the recipe: reloading on every refresh of it would be wasteful.
  const priced = JSON.stringify([recipe.servings, recipe.ingredients]);
  const [state, reload] = useResource(() => api.recipeCost(recipe.id), [recipe.id, priced]);
  useReloadOnReturn(reload);
  const cost = resourceData(state);
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState<number | null>(null);
  const line = changing === null ? null : (cost?.lines[changing] ?? null);

  const pick = async (choice: Candidate | 'text') => {
    if (!line) return;
    setChanging(null);
    try {
      await api.saveChoices(recipe.householdId, [
        choice === 'text' ? { name: line.name, textOnly: true } : { name: line.name, productId: choice.id },
      ]);
      reload();
    } catch {
      toast('No se pudo cambiar el producto', 'alert-circle');
    }
  };

  return (
    <View style={styles.card}>
      <Txt variant="title">Coste estimado</Txt>
      {cost ? (
        <>
          <Figures cost={cost} servings={recipe.servings} />
          <Button
            kind="soft"
            icon={open ? 'chevron-up' : 'chevron-down'}
            label={open ? 'Ocultar desglose' : 'Ver desglose'}
            onPress={() => setOpen((o) => !o)}
          />
          {open && cost.lines.map((l, i) => <Line key={i} line={l} onChange={() => setChanging(i)} />)}
        </>
      ) : state.status === 'failed' ? (
        <View style={styles.failed}>
          <Txt variant="caption">No se pudo calcular el coste.</Txt>
          <RetryButton onPress={reload} />
        </View>
      ) : (
        <Txt variant="caption">Calculando…</Txt>
      )}
      <ProductPicker
        householdId={recipe.householdId}
        row={line ? { product: line.product, suggestion: line } : null}
        onPick={pick}
        onClose={() => setChanging(null)}
      />
    </View>
  );
}

function Figures({ cost, servings }: { cost: RecipeCost; servings: number }) {
  const { total, perServing, household, excluded } = cost.figures;
  if (total === null) {
    return (
      <Txt variant="caption">No se puede estimar todavía. Sin contar: {notCounted(cost.lines)}.</Txt>
    );
  }
  const rows: [string, string][] = [
    [`Receta (${servings} ${servings === 1 ? 'ración' : 'raciones'})`, total],
    ['Por ración', perServing!],
    [`Para tu casa (${cost.householdSize} ${cost.householdSize === 1 ? 'persona' : 'personas'})`, household!],
  ];
  return (
    <View style={styles.figures}>
      {rows.map(([label, amount]) => (
        <View key={label} style={styles.figure}>
          <Txt style={styles.grow}>{label}</Txt>
          <Txt style={styles.amount}>≈ {euro(amount)}</Txt>
        </View>
      ))}
      {excluded > 0 && (
        <Txt style={styles.warning}>
          Estimación incompleta: no cuenta {excluded} {excluded === 1 ? 'ingrediente' : 'ingredientes'}: {notCounted(cost.lines)}.
        </Txt>
      )}
      <Txt variant="caption">Orientativo: cuenta solo la parte de cada paquete que usa la receta.</Txt>
    </View>
  );
}

function Line({ line, onChange }: { line: CostLine; onChange: () => void }) {
  return (
    <View style={styles.line}>
      <View style={styles.figure}>
        <Txt style={[styles.grow, styles.lineName]}>
          {[line.name, formatQuantity(line.quantity, line.unit)].filter(Boolean).join(' · ')}
        </Txt>
        <Txt style={styles.amount}>{line.cost === null ? '—' : euro(line.cost)}</Txt>
      </View>
      <View style={styles.figure}>
        <Txt variant="caption" style={styles.grow}>
          {[line.product?.name, line.excluded ? `No cuenta: ${EXCLUDED_TEXT[line.excluded]}` : null].filter(Boolean).join(' · ')}
        </Txt>
        <Button kind="soft" label="Cambiar" accessibilityLabel={`Cambiar el producto de ${line.name}`} onPress={onChange} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, gap: 10, ...shadow },
  figures: { gap: 6 },
  figure: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
  amount: { fontFamily: fonts.black, color: colors.primaryDark },
  warning: { fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
  failed: { alignItems: 'flex-start', gap: 6 },
  line: { gap: 4, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  lineName: { fontFamily: fonts.bold },
});
