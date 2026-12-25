import { describe, expect, it } from "vitest";

import { isCallerClosing, soundsLikeGoodbye } from "./callerGoodbye";

const lines = (text: string) => text.trim().split("\n").map((line) => line.trim());

describe("isCallerClosing", () => {
  it.each(lines(`
    Can you please hang up?
    Please hang up.
    I want to end this call.
    Please disconnect.
    You can end the call now.
    Hello, um, I called by mistake. Can you please hang up
    Goodbye
    That's all
    Okay, goodbye
    That's all I need, thank you
    Have a great day
    We are all set, thanks
    No, that's all. Thank you. Bye.
    No, that's it, thanks. Bye-bye.
    Bye bye.
    Okay, thank you so much, have a good one.
    Thank you, you too. Bye.
    No, that'll be all.
    No, that's everything. Thank you.
    Nope, that's all I needed.
    Alright, thanks, bye.
    All right then, goodbye.
    Perfect, thank you very much. Bye.
    Awesome, thanks. See you then.
    See you on Monday, bye.
    Thank you for your help, goodbye.
    Okay, bye now.
    Talk to you later.
    Tchau
    Até logo
    Tá bom, até logo
    Tudo certo, era só isso. Muito obrigado
    Era só isso, obrigado
    Muito obrigada, pode desligar a chamada agora
    Tchau, tchau.
    Beleza, valeu, tchau.
    Não, só isso mesmo, obrigado.
    Não, é só isso, tchau.
    Então tá, tchau.
    Obrigado, boa tarde.
    Muito obrigado, tchau tchau.
    Até segunda.
    Adiós
    Gracias, adiós.
    No, eso es todo, gracias.
  `))("ends the call: %s", (text) => {
    expect(isCallerClosing(text, "Your visit is booked for Tuesday.")).toBe(true);
    expect(isCallerClosing(text, undefined)).toBe(true);
  });

  it.each(lines(`
    Don't hang up.
    I'm not ready to hang up.
    What happens if I hang up?
    Can you hang up on someone else?
    What does hang up mean?
    Não desligue, ainda preciso de ajuda
    No cuelgues, necesito ayuda
    I don't want to say goodbye
    Not ready to hang up
    Thank you
    Okay, thanks.
    No, thank you.
    I'm good, thanks.
    Obrigado
    Não.
    Bom dia.
    Boa tarde, tudo bem
    Hello
    By the way, how much is it?
    Before I say bye, how much is it
    I said bye to my old plumber.
    That's all I know about the leak.
    No, that's all wrong.
    See you tomorrow at nine
    See you tomorrow?
    Yes, Tuesday at two works, bye.
    Tchau não, espera.
    Até amanhã dá pra ir?
  `))("keeps the call open: %s", (text) => {
    expect(isCallerClosing(text, "Your visit is booked for Tuesday.")).toBe(false);
    expect(isCallerClosing(text, undefined)).toBe(false);
  });

  it.each([
    ["No, thank you.", "Is there anything else I can help you with?", true],
    ["No, I'm good, thanks.", "Great. Can I help you with anything else today?", true],
    ["Não, obrigado.", "Posso ajudar em mais alguma coisa?", true],
    ["No, thank you.", "Would you like the earlier time?", false],
    ["You too, thanks.", "You're all set. Have a great day!", true],
    ["Obrigado, você também.", "Tenha um ótimo dia!", true],
    ["You too, thanks.", "I have Tuesday at two.", false],
    ["Só isso mesmo.", "É só o ar da sala?", false],
    ["Okay, bye.", "What's the address?", true],
    ["Yes, perfect, thank you. Bye.", "Shall I book Tuesday at two?", false],
  ])("%s after \"%s\": %s", (caller, receptionist, ends) => {
    expect(isCallerClosing(caller, receptionist)).toBe(ends);
  });

  it("stays fast on long speech", () => {
    const started = performance.now();
    isCallerClosing(`${"thank you so much okay bye ".repeat(400)}and one more thing`, undefined);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("soundsLikeGoodbye", () => {
  it.each(["You're all set. Have a great day!", "Thanks for calling, goodbye.", "Take care. We'll see you Tuesday.", "Enjoy the rest of your day!", "Obrigado, até logo!", "Que tenga un buen día."])("yes: %s", (text) => {
    expect(soundsLikeGoodbye(text)).toBe(true);
  });
  it.each(["We'll take care of it.", "We have a morning slot and an evening slot.", "Have a great day! Anything else?", "Your visit is Tuesday at two.", "", undefined])("no: %s", (text) => {
    expect(soundsLikeGoodbye(text)).toBe(false);
  });
});
