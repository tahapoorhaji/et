/**
 * نقطه جایگزینی مستقیم `vendor/telegram-tt/src/api/gramjs/index.ts`.
 * تمام ۱۳ export واقعی نسخه `13.0.8` را پیاده‌سازی می‌کند تا هیچ فایلی داخل
 * `vendor/telegram-tt/` نیازی به تغییر مستقیم نداشته باشد.
 */
import { EitaaTransportRouter } from "./router.js";

export { EitaaTransportRouter } from "./router.js";
export { EitaaHostClient } from "./host-client.js";
export {
  mapEitaaChatToApiChat,
  mapEitaaMessageToApiMessage,
  mapEitaaUserToApiUser,
  makeApiUpdate,
} from "./mappers.js";
export { DISABLED_TELEGRAM_METHODS, isDisabledMethod } from "./stubs.js";

let activeRouter = new EitaaTransportRouter();
let debugLogEnabled = false;

export function setActiveTransportRouter(router) {
  activeRouter = router;
}

export function getActiveTransportRouter() {
  return activeRouter;
}

export function prepareApiWorker() {
  // در معماری Eitaa Transport نیازی به Worker اختصاصی GramJS نیست.
}

export function initApi(onUpdate, _initialArgs) {
  return activeRouter.init(onUpdate);
}

export async function closeApi(shouldClearLocalDb) {
  await activeRouter.call("destroy");
  if (shouldClearLocalDb) {
    activeRouter = new EitaaTransportRouter();
  }
  return true;
}

export async function reconnectApi() {
  activeRouter.emitUpdate({ "@type": "requestReconnectApi" });
}

export function callApi(fnName, ...args) {
  if (debugLogEnabled) {
    console.debug("[EitaaTransport] callApi:", fnName, args);
  }
  return activeRouter.call(fnName, ...args);
}

export function callApiLocal(fnName, ...args) {
  return activeRouter.call(fnName, ...args);
}

export function cancelApiProgress() {
  // پیشرفت عملیات از طریق timeout کنترل می‌شود.
}

export function cancelApiProgressMaster() {
  // سازگاری امضا با telegram-tt
}

export function handleMethodCallback() {
  // سازگاری امضا با telegram-tt
}

export function handleMethodResponse() {
  // سازگاری امضا با telegram-tt
}

export function updateLocalDb(name, prop, value) {
  activeRouter.updateLocalDb(name, prop, value);
}

export function updateFullLocalDb(initial) {
  activeRouter.updateFullLocalDb(initial);
}

export function setShouldEnableDebugLog(value) {
  debugLogEnabled = Boolean(value);
}
