import { toast } from "@/components/toast";
import { imprimirBluetooth } from "./bluetooth";
import { escpos } from "./escpos";

// Imprime HTML num iframe oculto, um de cada vez. Com Chrome --kiosk-printing não abre diálogo.
// No kiosk o print() volta antes do Chrome terminar de mandar o cupom: tirar o iframe cedo ou chamar o próximo
// print() logo em seguida faz o Chrome descartar a via (vinha 1 só, ou nenhuma). Espera o "afterprint" + folga.
let fila: Promise<void> = Promise.resolve();
const FOLGA_MS = 1500;
const LIMITE_MS = 8000;

export type ModoImpressao = "navegador" | "bluetooth" | "rawbt";
export const CHAVE_MODO = "impressao:modo"; // por aparelho (localStorage, JSON), lido pelo useArmazenado na tela de configuração

function modo(): ModoImpressao {
  try { return JSON.parse(localStorage.getItem(CHAVE_MODO) ?? '"navegador"'); } catch { return "navegador"; }
}
const largura = (html: string) => (/size: 58mm/.test(html) ? 58 : 80);

// RawBT (app Android) recebe um intent por vez: junta as vias que chegam juntas num envio só.
let pendente: Uint8Array[] = [];
function rawbt(dados: Uint8Array) {
  pendente.push(dados);
  if (pendente.length > 1) return;
  setTimeout(() => {
    const tudo = new Uint8Array(pendente.reduce((n, p) => n + p.length, 0));
    pendente.reduce((n, p) => (tudo.set(p, n), n + p.length), 0);
    pendente = [];
    let bin = "";
    tudo.forEach((b) => (bin += String.fromCharCode(b)));
    // Sem o app instalado, o Chrome abre a Play Store nele.
    location.href = `intent:base64,${btoa(bin)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
  }, 300);
}

export function imprimir(html: string) {
  const m = modo();
  if (m !== "navegador") {
    fila = fila
      .then(async () => {
        const dados = escpos(html, largura(html));
        if (m === "rawbt") rawbt(dados);
        else await imprimirBluetooth(dados);
      })
      .catch((e) => { toast.erro(`Não imprimiu: ${e instanceof Error ? e.message : e}`); });
    return fila;
  }
  fila = fila.then(
    () =>
      new Promise<void>((pronto) => {
        const f = document.createElement("iframe");
        // Sem allow-scripts: mesmo se algum texto escapar do escape, nada roda dentro do cupom.
        f.setAttribute("sandbox", "allow-same-origin allow-modals");
        f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
        let feito = false;
        const terminar = () => {
          if (feito) return;
          feito = true;
          setTimeout(() => { f.remove(); pronto(); }, FOLGA_MS);
        };
        f.onload = () => {
          const w = f.contentWindow!;
          w.addEventListener("afterprint", terminar, { once: true });
          setTimeout(terminar, LIMITE_MS); // navegador sem afterprint: não trava a fila
          w.focus();
          w.print(); // bloqueia até o diálogo fechar (ou retorna logo no kiosk)
        };
        f.srcdoc = html;
        document.body.appendChild(f);
      }),
  );
  return fila;
}
