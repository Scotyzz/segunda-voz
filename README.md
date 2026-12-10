# Segunda Voz

Protótipo web (mobile-first) para cantar **segunda voz (harmonia)**. Tudo roda no navegador, sem backend. Tem duas abas:

- **🎤 Aprender a 2ª voz**: você manda uma música, o app separa a voz do cantor, mostra onde a segunda voz encaixa e quais notas cantar, toca um guia e confere a sua afinação enquanto você canta por cima.
- **🤖 Gerar com minha voz**: grava você cantando a melodia e gera a segunda voz com a sua própria voz, mudando o tom da gravação.

Acesse em https://scotyzz.github.io/segunda-voz/ (deploy automático via GitHub Pages).

## Como usar

```bash
npm install
npm run model      # baixa o modelo de separação de voz (~67 MB) para public/models/
npm run dev        # http://localhost:5173 (o microfone funciona em localhost)
npm test           # testes unitários (Vitest)
npm run build      # build de produção em dist/
```

### Abrir no celular

O microfone só funciona em **HTTPS** ou **localhost**. Opções:

1. **Mesma rede Wi-Fi, com HTTPS de desenvolvimento**
   ```bash
   npm run dev:https          # vite --host com certificado autoassinado
   ```
   Abra no celular o endereço `https://192.168.x.x:5173` mostrado em "Network" e aceite o aviso de certificado.
   (Com `npm run dev:host`, sem HTTPS, a página abre, mas o microfone fica bloqueado; o botão **Exemplo** funciona mesmo assim.)
2. **Deploy na Vercel** (HTTPS automático): `npx vercel` na pasta do projeto, ou importe o repositório em vercel.com. Ela detecta o Vite sozinha (build `npm run build`, saída `dist`).
3. **Túnel** (ex.: `npx cloudflared tunnel --url http://localhost:5173`): gera uma URL HTTPS pública temporária.

## Fluxo: Aprender a 2ª voz

1. Escolher a música (dá para recortar só o refrão, por exemplo) e tocar em **Analisar**. A IA separa a voz do cantor do instrumental.
2. O app extrai a melodia do cantor (YIN + segmentação de notas) e detecta o tom, combinando o croma do instrumental (60%) com as notas da melodia (40%). Dá para trocar o tom e o tipo de segunda voz.
3. A melodia é dividida em frases (pelos respiros). Cada frase ganha uma nota: notas longas e trechos que se repetem (refrão) recebem ★ e já vêm ligados; passagens rápidas ficam de fora. Para cada frase aparecem as notas do cantor e as **suas notas**, e dá para ouvir só aquela frase.
4. Estudar com mixer (instrumental, voz do cantor, guia, sua voz). O guia pode ser a **própria voz do cantor** levada para a linha da segunda voz (PSOLA) ou um tom puro, e só toca nas frases ligadas.
5. **Cantar por cima**: a sua altura aparece ao vivo no piano roll (linha branca, na oitava mais próxima da nota alvo). No fim sai a porcentagem de acerto (±½ semitom), no total e por frase.
6. Ouvir junto e baixar o WAV com os volumes atuais.

O botão **Exemplo (sem IA)** usa a melodia sintética já separada do playback, para testar sem baixar o modelo.

## Fluxo: Gerar com minha voz

1. (Opcional) escolher um playback MP3/WAV/M4A. Dá para ouvir, recortar só o trecho que você vai cantar e **tirar a voz do cantor** (com IA ou no modo rápido).
2. Escolher o tom (Dó a Si, maior/menor), ou usar **Detectar tom** depois de gravar.
3. Gravar com fone de ouvido. A voz é alinhada ao playback descontando a latência estimada; há um ajuste fino manual.
4. Escolher a segunda voz: terça acima, terça abaixo, sexta abaixo, quinta acima ou oitava abaixo.
5. Gerar e ouvir: só a 2ª voz / voz + 2ª voz / tudo + playback, com volume de cada faixa.
6. Baixar em WAV (normalizado, com limitador).

O botão **Exemplo** gera uma melodia sintética com timbre de voz e um playback de acordes, para testar sem microfone.

## Arquitetura

```
src/
  dsp/                 funções puras em TypeScript (testáveis sem navegador)
    fft.ts             FFT radix-2
    yin.ts             YIN com função diferença via FFT (frame 2048)
    pitchTrack.ts      YIN frame a frame (hop 256), gate de voz, correção de oitava, medianas
    segment.ts         segmentação em notas com histerese + estimativa de afinação global
    music.ts           escalas, harmonia diatônica e tratamento de notas cromáticas
    keyDetect.ts       Krumhansl-Schmuckler sobre histograma de classes de altura
    psola.ts           TD-PSOLA com razão variável + casamento de envelope
    harmonizer.ts      pipeline: análise → curva de semitons (rampas de 30 ms) → PSOLA
    mix.ts / wav.ts    mixagem, normalização, limitador com lookahead, WAV 16 bits
    synth.ts           melodia sintética do botão Exemplo
  worker/              Web Worker que roda o DSP (com progresso) + cliente com Promises
  audio/engine.ts      Web Audio: gravação via AudioWorklet, reprodução multipista
  components/PianoRoll.tsx   piano roll em canvas (voz principal + segunda voz)
public/recorder-worklet.js   AudioWorklet de gravação (timestamps por amostra)
```

### Processamento de áudio

- **Pitch (YIN)**: a função diferença é calculada com energias acumuladas e uma correlação cruzada por FFT (2 FFTs de 2048 por frame), seguida de CMND, limiar absoluto (0,15) e interpolação parabólica. Frames de 2048 amostras, hop de 256.
- **Suavização**: correção de saltos de oitava contra uma mediana de ~130 ms, mediana curta de 5 frames (preserva o vibrato), remoção de ilhas < 40 ms e preenchimento de buracos < 30 ms.
- **Notas**: quantização em semitons com histerese (a nota só muda se o pitch se afastar > 0,6 semitom por ≥ 35 ms), descontando a afinação global do cantor; deslizes curtos de entrada/saída/passagem são unidos à nota vizinha.
- **Harmonia diatônica**: cada nota anda N graus na escala (terça = ±2 graus, sexta abaixo = −5, quinta = +4), então a terça tem 3 ou 4 semitons conforme o grau. Nota fora da escala: entre os tamanhos cromáticos do intervalo, escolhe o que cai na escala; empates vão para o mais próximo do deslocamento das notas vizinhas.
- **Afinação natural**: o deslocamento inteiro de cada nota é aplicado como razão `2^(semitons/12)` sobre a altura *realmente cantada*, então o vibrato e a expressão continuam (sem efeito autotune). As trocas entre notas viram rampas de ~30 ms.
- **TD-PSOLA**: marcas de pitch sincronizadas com a forma de onda (pico inicial + rastreamento por correlação), grãos com janela de Hann assimétrica (reconstrução perfeita na razão 1) recolocados com espaçamento período/razão. Os grãos guardam a resposta do trato vocal, então os **formantes são preservados** (sem efeito esquilo). Trechos sem voz são copiados sem mudança. Depois o envelope de volume é casado com o original.
- **Saída**: cada faixa é normalizada a −20 dBFS RMS; o WAV é normalizado a −16 dBFS RMS e passa por um limitador com lookahead e teto de −1 dBFS. Na reprodução ao vivo, um DynamicsCompressor funciona como limitador.

### Tirar a voz do cantor (gerar o playback)

- **Com IA**: modelo [UVR-MDX-NET Inst HQ 3](https://github.com/TRvlvr/model_repo) (Ultimate Vocal Remover), rodando no navegador com [onnxruntime-web](https://onnxruntime.ai/), em WebGPU quando há suporte e senão em WASM. O áudio é reamostrado para 44,1 kHz e cortado em trechos de ~6 s. Cada trecho vira espectrograma estéreo (STFT de 6144 pontos, hop 1024, as 3072 primeiras faixas, no mesmo formato do `torch.stft` usado pelo UVR), passa pelo modelo e volta ao tempo. Os trechos vizinhos se emendam com crossfade. O modelo é baixado uma vez e fica no Cache Storage do navegador.
- **Rápido**: cancela o canal central (L−R) e devolve os graves do centro (baixo/bumbo). É instantâneo, mas só funciona quando a voz está no centro da mixagem.
- **Várias threads no GitHub Pages**: o WASM com threads exige isolamento de origem (cabeçalhos COOP/COEP), que o Pages não permite configurar. O `public/coi-serviceworker.js` acrescenta esses cabeçalhos via service worker.
- O deploy baixa o modelo durante o build e o publica junto com o site, então tudo é servido do mesmo endereço (sem servidor extra e sem bloqueio de CORS).

Medições (máquina de testes, CPU): ~35 s por trecho de 6 s com 1 thread e ~12 s com 4 threads. No navegador com 4 threads, uma música de 14 s levou 32 s. No celular, o WebGPU deve ser bem mais rápido que a CPU. Na falta dele, recorte só o trecho que você vai cantar.

### Latência

O AudioWorklet envia cada bloco com o seu `currentFrame`, então o app sabe exatamente qual amostra gravada corresponde a qual instante do playback. A latência compensada é `baseLatency + outputLatency + latência de entrada` (quando o navegador informa), mais o ajuste manual salvo no aparelho.

## Testes

`npm test` cobre: YIN com senoides sintéticas (44,1/48 kHz) e sinais harmônicos, harmonia diatônica em Dó maior e Lá menor (incluindo notas cromáticas), detecção de tom (inclusive as 24 tonalidades e o áudio do exemplo), deslocamento real de pitch do PSOLA medido com YIN, preservação de formantes, segmentação do exemplo, limitador e WAV.

## Limitações conhecidas

- A separação com IA em CPU é lenta para músicas inteiras. Recorte o trecho antes ou use um aparelho com WebGPU.

- Deslocamentos grandes (quinta, oitava) soam mais artificiais que terças/sextas, como em todo PSOLA.
- A harmonia usa a escala maior ou menor natural; não segue os acordes do playback.
- Polifonia ou playback vazando para o microfone atrapalham a detecção de pitch (por isso o fone de ouvido).
