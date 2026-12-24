/**
 * Runs in <head>, before anything is painted, so a dark page never starts white.
 * It must agree with ThemeProvider, which takes over once the app loads.
 */
export const themeScript = `(function(){var t;try{t=localStorage.getItem("theme")}catch(e){}var d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches),r=document.documentElement;r.classList.toggle("dark",d);r.style.colorScheme=d?"dark":"light"})()`;
