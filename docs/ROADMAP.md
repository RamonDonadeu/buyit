# Roadmap y notas

## Fase 1
- [x] Login: cuenta propia (email + contraseña) y Google
- [x] Ingestor de Mercadona (productos + historial de precios)
- [x] Listas de la compra compartidas (grupo/household → listas → items), con código de invitación
- [x] Buscador de productos (Postgres `pg_trgm` + `unaccent`; Meilisearch si no basta)
- [x] Identidad visual de Buy It (verde albahaca + mandarina, Nunito) y menú: Lista, Buscar, Favoritos, Menú, Recetas
- [x] Buscar: filtro por supermercado (uno, varios o todos), 30 resultados por página con scroll infinito,
      cantidades de la lista activa visibles en cada producto, agrupado por tipo de producto
- [x] Favoritos (por usuario): deslizar o tocar la estrella; salen primero en Buscar y tienen su pantalla
- [x] Eliminar listas (con confirmación) y "Devolver todo a la lista" (reponer lo comprado)
- [x] Segundo supermercado: Consum (API pública con EAN). Dia, Carrefour y Alcampo bloquean (403)
- [x] Third store: Dia (JSON embedded in category pages; its firewall accepts a bot agent with a
      contact URL). Carrefour and Alcampo still block identified bots (see docs/design)
- [x] Tracked refresh: only the prices of products in use, one request each (`ingest --tracked`)
- [x] Pestaña Ofertas: ofertas de Consum y bajadas de precio de Mercadona, por tienda y mayor descuento
- [x] Buscar: orden alfabético sin agrupar; favoritos primero solo al buscar texto
- [x] Búsqueda por relevancia, desde el inicio de palabra, con plurales, sinónimos
      (`apps/api/src/search/synonyms.txt`) y tolerancia a erratas
- [x] Actualización automática diaria de catálogos (06:00, configurable con INGEST_CRON)
- [x] Dieta vegetariana / vegana (Perfil › Mi dieta): por categoría + palabras del nombre, orientativo
      (reglas en `apps/api/src/ingest/diet.rs`; se recalcula tras cada actualización)
- [ ] Alergias e intolerancias (sin gluten, sin lactosa…) con los alérgenos oficiales de Mercadona
- [ ] Guardar "Mi dieta" en la cuenta (ahora es por dispositivo) y aplicarla también al menú semanal
- [x] Pantalla Categorías (botón en Buscar): árbol común de 26 categorías; Consum se asigna
      automáticamente al árbol de Mercadona por votación de nombres parecidos (`listacompra-api categories`)
- [ ] Corregir a mano asignaciones dudosas de Consum (tabla `category_map`, columna `manual`)
- [ ] Cruzar el mismo producto entre tiendas por EAN (Mercadona no da EAN: habrá que emparejar por nombre)
- [ ] Ajustes de usuario guardados en la cuenta (ahora son por dispositivo)
- [ ] ¿Favoritos compartidos por la familia en vez de por usuario?
- [ ] Botón "añadir todos mis favoritos a la lista"
- [ ] Sincronización en tiempo real (ahora la app consulta cada 3–5 s; pasar a SSE/WebSocket)
- [ ] Notificaciones push cuando alguien edita una lista compartida
- [ ] Más supermercados (un ingestor por cadena, cruce por EAN)

## Fase 2
- [x] Recetas del grupo: ingredientes con cantidad y unidad, raciones, pasos, tiempo, etiquetas y foto
- [x] Ingredientes genéricos → productos: sugerencias sin IA en el supermercado preferido del grupo,
      elecciones recordadas y despensa («siempre tengo») (`apps/api/src/matching`)
- [x] Añadir los ingredientes de una receta a la lista, con revisión de productos y cantidades
- [ ] Alias de ingredientes que las tiendas llaman de otra forma (p. ej. «leche de coco»)
- [x] Menú semanal del grupo: desayuno, comida y cena por día, con varias recetas o texto y comensales por comida
- [x] Menú semanal: mandar a la lista los ingredientes de los días elegidos, con la misma revisión
- [x] Menú semanal: copiar la semana anterior (rellenando huecos o reemplazando)
- [x] Coste estimado por receta, por ración y para la casa, según el supermercado preferido

### Notas / ideas
- **Menú: mostrar coste por receta y coste para la familia.** El usuario configura cuántas
  personas son en su familia (`household_size`) y el menú muestra el precio total escalado a
  ese número. Cada receta guarda sus raciones base; coste familia = coste receta / raciones base × personas.
  - Guardar `household_size` en el grupo (household), no en el usuario, para que las listas
    compartidas y el menú compartan el mismo valor.
- Ideas para la IA (por definir): sugerir recetas según lo que hay en la lista, mapear
  ingredientes de texto libre a productos del catálogo, proponer menús dentro de un presupuesto.

## Capa de pago (futuro)
- `users.plan` ya existe (`free` | `premium`). Aplicar límites por plan en el backend
  (nº de listas, miembros, recetas) y añadir Stripe / RevenueCat cuando toque.

## Deuda conocida
- El botón de Google usa `expo-auth-session` (marcado como deprecado por Expo). Migrar a
  `@react-native-google-signin/google-signin` cuando se haga un dev build.
- Scraping de Mercadona: API no oficial; revisar términos de uso antes de monetizar.
