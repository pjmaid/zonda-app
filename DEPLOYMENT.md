# Publicación y reversión segura

## Entornos

Usar proyectos de Supabase independientes para `test` y `production`. Nunca probar migraciones, restauraciones o políticas RLS nuevas sobre la base productiva.

Antes de cada despliegue, editar `runtime-config.js`:

- `environment`: `test` o `production`.
- `appVersion`: debe coincidir con `VERSION`.
- `releaseId`: SHA completo del commit que se despliega.
- `supaUrl` y `supaKey`: proyecto correspondiente al entorno. La anon key es pública; ninguna `service_role` puede estar en estos archivos.

## Secuencia de publicación

1. Crear una rama y un release candidato inmutable.
2. Ejecutar `node --test tests/*.test.js`.
3. Ejecutar `node scripts/verify-release.mjs test`.
4. Crear un backup administrado de Supabase y registrar su identificador.
5. Aplicar las migraciones pendientes en `test`, en el orden del README.
6. Desplegar `crear-usuario` e `ia`, y luego los archivos web en `test`.
7. Completar las pruebas manuales del README con dos usuarios y dos navegadores.
8. Probar una restauración en un proyecto desechable y reconciliar cantidades.
9. Aprobar el release y cambiar la configuración a `production`.
10. Repetir backup, migraciones, funciones y web. Registrar quién aprobó, commit, hora y resultado.

No publicar `index.html` antes de las migraciones: el cliente nuevo depende de las RPC y tablas nuevas.

## Reversión

Ante un error, primero detener nuevas escrituras poniendo el sitio en mantenimiento. Después:

1. Conservar logs, release afectado y hora del incidente.
2. Revertir los archivos web y Edge Functions al release anterior.
3. No deshacer una migración de datos con SQL improvisado.
4. Si la migración es compatible hacia atrás, mantenerla y validar el cliente anterior.
5. Si hubo corrupción, restaurar el backup en un proyecto separado, comparar y aprobar la recuperación antes de reemplazar producción.
6. Registrar el incidente y la reconciliación de filas por tabla.

El JSON exportado por Zonda es una copia operativa de los registros visibles y no reemplaza el backup administrado de PostgreSQL ni incluye los archivos binarios de Storage.

## Avisos de cumpleaños

El remitente es la función `birthday-push`. La interfaz permite el alta y la baja por cuenta, centro y navegador. Solo aparecen pacientes con `estado = 'activo'`, fecha de nacimiento válida y estudio visible. La función envía una señal Web Push sin cuerpo. El dispositivo genera un mensaje genérico y los datos se consultan en la sesión de Zonda.

En cada entorno, aplicar en orden las migraciones `birthday_push`, `birthday_push_cron` y `patient_contacts` y desplegar la función con sus dos archivos. La función verifica la sesión para entregar la clave pública y exige una credencial independiente para los envíos del programador. La clave privada de firma y la del programador se mantienen en el servidor.

El administrador habilita el programador ejecutando `select zonda_push.configure_scheduler('<ref-del-proyecto>')` en el proyecto correspondiente. El trabajo `zonda-birthday-push` se ejecuta cada cinco minutos y solo invoca el envío si hay un recordatorio pendiente. Se puede pausar con `select cron.alter_job(jobid, active := false) from cron.job where jobname = 'zonda-birthday-push'`, conservando las suscripciones. Para verificar la firma sin enviar notificaciones, la función acepta la acción autenticada `check`.

Los datos opcionales de contacto se guardan en un esquema independiente. El respaldo JSON descargable de Zonda no los incluye. Para recuperarlos ante una contingencia, se necesita el respaldo administrado de la base. Con un paciente ficticio, verificar que el personal asignado pueda completar y consultar sus contactos, que el protocolo de destino no herede los del anterior y que no aparezcan en notificaciones externas.

Para probar el circuito completo, usar un centro de prueba y un paciente ficticio activo con el cumpleaños local de hoy. En **Hoy → Avisos de cumpleaños en este navegador**, activar los avisos en un dispositivo de prueba, permitir las notificaciones y cerrar la pestaña. Comprobar la recepción y la apertura de Zonda desde el aviso. Controlar también un día en que solo haya cumpleaños de pacientes en screening. No usar fechas de pacientes reales en esta prueba.
