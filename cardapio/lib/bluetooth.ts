// Térmica Bluetooth (BLE) pelo Chrome do Android, via Web Bluetooth. Escolher a impressora exige um toque do usuário;
// depois o painel reconecta sozinho enquanto a página estiver aberta.

// Serviços de escrita das mini térmicas genéricas (PT-210, MPT-II, Goojprt, Xprinter...). Só os listados ficam acessíveis.
const SERVICOS = [
  0x18f0, 0xff00, 0xffe0, 0xfee7, 0xae30, 0xae3a,
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2", "49535343-fe7d-4ae5-8fa9-9fafd205e455",
].map((s) => (typeof s === "number" ? `0000${s.toString(16).padStart(4, "0")}-0000-1000-8000-00805f9b34fb` : s));

type Caracteristica = {
  properties: { write: boolean; writeWithoutResponse: boolean };
  writeValueWithResponse(b: BufferSource): Promise<void>;
  writeValueWithoutResponse(b: BufferSource): Promise<void>;
};
type Dispositivo = {
  name?: string;
  gatt: { connected: boolean; connect(): Promise<{ getPrimaryServices(): Promise<{ getCharacteristics(): Promise<Caracteristica[]> }[]> }> };
};
type Bluetooth = {
  requestDevice(o: { acceptAllDevices: boolean; optionalServices: string[] }): Promise<Dispositivo>;
  getDevices?(): Promise<Dispositivo[]>;
};
const bt = () => (navigator as Navigator & { bluetooth?: Bluetooth }).bluetooth;

let dispositivo: Dispositivo | null = null;
let escrita: Caracteristica | null = null;

export const temBluetooth = () => typeof navigator !== "undefined" && !!bt();
export const nomeImpressora = () => dispositivo?.name ?? null;

// Precisa ser chamada num clique (o Chrome abre a lista de aparelhos).
export async function escolherImpressora() {
  dispositivo = await bt()!.requestDevice({ acceptAllDevices: true, optionalServices: SERVICOS });
  escrita = null;
  await conectar();
  return dispositivo.name ?? "Impressora";
}

async function conectar() {
  // Página recarregada: o Chrome pode devolver a impressora já autorizada, sem novo toque.
  dispositivo ??= (await bt()?.getDevices?.())?.[0] ?? null;
  if (!dispositivo) throw new Error("Impressora Bluetooth não conectada: toque em Conectar, em Configurações ▸ Impressoras");
  if (escrita && dispositivo.gatt.connected) return escrita;
  const gatt = await dispositivo.gatt.connect();
  for (const s of await gatt.getPrimaryServices()) {
    for (const c of await s.getCharacteristics()) {
      if (c.properties.writeWithoutResponse || c.properties.write) { escrita = c; manterTelaLigada(); return c; }
    }
  }
  throw new Error("Essa impressora não aceitou o envio por Bluetooth");
}

// shortcut: blocos de 20 bytes (cabem em qualquer MTU) com pausa curta; se ficar lento demais numa impressora, aumentar o bloco.
const BLOCO = 20;
const PAUSA_MS = 15;

export async function imprimirBluetooth(dados: Uint8Array) {
  let c: Caracteristica;
  try { c = await conectar(); } catch (e) {
    escrita = null; // a conexão caiu (impressora desligou, tela apagou): tenta mais uma vez do zero
    if (!dispositivo) throw e;
    c = await conectar();
  }
  for (let i = 0; i < dados.length; i += BLOCO) {
    const parte = dados.slice(i, i + BLOCO);
    if (c.properties.writeWithoutResponse) {
      await c.writeValueWithoutResponse(parte);
      await new Promise((r) => setTimeout(r, PAUSA_MS)); // sem resposta não há controle de fluxo: não estourar o buffer dela
    } else await c.writeValueWithResponse(parte);
  }
}

// Com a tela apagada o Android suspende a página e o pedido não sai: mantém a tela ligada com o painel aberto.
let travaPedida = false;
function manterTelaLigada() {
  const wl = (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<unknown> } }).wakeLock;
  if (travaPedida || !wl) return;
  travaPedida = true;
  const pedir = () => { if (document.visibilityState === "visible") wl.request("screen").catch(() => {}); };
  pedir();
  document.addEventListener("visibilitychange", pedir);
}
