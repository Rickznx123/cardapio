// Imprime HTML num iframe oculto, um de cada vez. Com Chrome --kiosk-printing não abre diálogo.
// No kiosk o print() volta antes do Chrome terminar de mandar o cupom: tirar o iframe cedo ou chamar o próximo
// print() logo em seguida faz o Chrome descartar a via (vinha 1 só, ou nenhuma). Espera o "afterprint" + folga.
let fila: Promise<void> = Promise.resolve();
const FOLGA_MS = 1500;
const LIMITE_MS = 8000;

export function imprimir(html: string) {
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
