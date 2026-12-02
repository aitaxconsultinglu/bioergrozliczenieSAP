/**
 * Eksport do SAP w sztywnym układzie kolumn ustalonym z działem handlowym klient:
 *   Numer linii | Numer usługi | Krótki tekst | Ilość | Pozostało | Podst. t.JM | Cena |
 *   Wartość | Cena Mat. | Ilość Mat. | Nr Mat. dostawcy
 *
 * CAŁE mapowanie danych na kolumny SAP jest w tym jednym pliku - gdy dział handlowy
 * potwierdzi szczegóły na realnym przykładzie, zmienia się tylko funkcja wierszeSap().
 *
 * ZAŁOŻENIA DO POTWIERDZENIA z działem handlowym (na podstawie cennika i starych kart):
 *  1. "Numer linii" = numer linii ZAMÓWIENIA w SAP - nadaje go klient przy tworzeniu
 *     zamówienia (potwierdzone przez dział handlowy 2026-10-13), więc NIE pochodzi z cennika.
 *     Bierzemy go z pozycji (nr_linii_sap), a gdy pusty - z numeru linii zlecenia dla usług
 *     (linia_uslugi) albo materiałów (linia_materialy). Brak = pusta komórka do uzupełnienia w SAP.
 *  2. Materiał idzie pod uniwersalną usługę materiałową z ceną 1 zł/JD (INDEKS_MATERIALU z ustawień;
 *     pozycje materiałowe cennika mają starszy indeks INDEKS_MATERIALU_CENNIK, stąd osobna wartość
 *     do ich rozpoznawania), więc Ilość = wartość z narzutem, Cena = 1.
 *     Dodatkowo wypełniamy Cena Mat. (cena jedn. z narzutem) i Ilość Mat. (sztuki),
 *     a Krótki tekst = nazwa materiału (max 40 znaków - limit krótkiego tekstu SAP).
 *  3. Dopłata procentowa (np. przezwojenie) jest wliczona w cenę pozycji.
 *  4. "Pozostało" i "Nr Mat. dostawcy" zostają puste.
 *  5. Materiał dostarczony przez klienta (narzut 0%) nie jest eksportowany - brak wartości
 *     do rozliczenia. Materiał od innego wpisanego dostawcy jest eksportowany normalnie.
 *  7. Usługa obca: pozycja cennika usługi obcej (INDEKS_USLUGI_OBCEJ, cena 1 zł/JD), więc - jak materiał -
 *     Ilość = wartość z faktury z narzutem, Cena = 1, Krótki tekst = opis usługi.
 *  6. Pozycja spoza cennika: pusty "Numer linii" (klient nadaje go w SAP), indeks SAP
 *     jeśli kierownik go wpisał, opis/JM/cena wpisane ręcznie. Panel oznacza takie
 *     zlecenia do weryfikacji przez dział handlowy.
 */
import { cenaJednMaterialu, cenaUslugi, czyMaterialKlienta, grosze, podzialMaterialu, przydzielBraki, wartoscUslugi, wartoscUslugiObcej, nazwaKlienta } from './obliczenia'
import type { Dostawca, PozycjaCennika } from './types'

/** Pełny wiersz rozliczenia (11 pól z BRIEF 3.5) - z niego powstaje układ do wklejenia. */
export const KOLUMNY_PELNE = [
  'Numer linii', 'Numer usługi', 'Krótki tekst', 'Ilość', 'Pozostało', 'Podst. t.JM',
  'Cena', 'Wartość', 'Cena Mat.', 'Ilość Mat.', 'Nr Mat. dostawcy',
] as const

/**
 * Układ do wklejenia w Fiori (wzór od działu handlowego 2026-10-19): bez kolumn Pozostało,
 * Podst. t.JM i Cena - tak wygląda XLSX, podgląd i tekst kopiowany do schowka.
 */
export const KOLUMNY_SAP = [
  'Numer linii', 'Numer usługi', 'Krótki tekst', 'Ilość', 'Wartość', 'Cena Mat.', 'Ilość Mat.', 'Nr Mat. dostawcy',
] as const
/** Kolumny układu z kwotami w zł (do formatowania w podglądzie). */
export const KOLUMNY_KWOT = new Set([4, 5])

export type KomorkaSap = string | number | null
export type WierszSap = [number | null, string, string, number, null, string, number, number, number | null, number | null, null]

/** Pełny wiersz -> układ do wklejenia (KOLUMNY_SAP). */
export function ukladFiori(w: WierszSap): KomorkaSap[] {
  return [w[0], w[1], w[2], w[3], w[7], w[8], w[9], w[10]]
}

/** Indeksy SAP z umowy - z tabeli ustawien w bazie (repozytorium jest publiczne), ustawiane przez
 *  DostawcaSlownikow po zalogowaniu (ustawIndeksySap). Eksportowane jako zywe wiazania ESM:
 *  importujacy widzi wartosc ustawiona pozniej.
 *  INDEKS_MATERIALU - pod nim eksportujemy material; INDEKS_MATERIALU_CENNIK - stary indeks, ktorym
 *  oznaczone sa pozycje materialowe w cenniku; INDEKS_USLUGI_OBCEJ - pozycja "usluga obca". */
export let INDEKS_MATERIALU = ''
export let INDEKS_MATERIALU_CENNIK = ''
export let INDEKS_USLUGI_OBCEJ = ''

export function ustawIndeksySap(material: string, materialCennik: string, uslugaObca: string) {
  INDEKS_MATERIALU = material
  INDEKS_MATERIALU_CENNIK = materialCennik
  INDEKS_USLUGI_OBCEJ = uslugaObca
}
export const GRUPA_ROBOCIZNY = 310
const MAKS_KROTKI_TEKST = 40

export interface ZlecenieDoEksportu {
  id: string
  mpk: string
  nr_zamowienia: string | null
  pozycja_zamowienia: number | null
  nazwa: string
  linia_uslugi?: number | null
  linia_materialy?: number | null
  nr_azo?: string | null
  dokument?: string | null
  konto?: string | null
  uslugi_obce?: {
    opis: string
    wykonawca: string | null
    numer_faktury: string | null
    wartosc_zakupu: number
    narzut_proc: number
    nr_linii_sap: number | null
    kolejnosc: number
  }[]
  pozycje_uslug: {
    ilosc: number
    cena: number
    doplata_proc: number
    kolejnosc: number
    /** null = pozycja spoza cennika */
    cennik_pozycje: PozycjaCennika | null
    /** Inny dział, który wykonał pracę (kooperacja godzinowa / usługa wewnętrzna). */
    mpk_wykonawcy?: string | null
    wlasny_opis?: string | null
    wlasna_jm?: string | null
    wlasny_indeks?: string | null
    nr_linii_sap?: number | null
  }[]
  pozycje_materialowe: {
    nazwa: string
    ilosc: number
    wartosc_zakupu: number
    narzut_proc: number
    dostawca: Dostawca
    kolejnosc: number
    jm?: string
    numer_faktury?: string | null
    /** Ile z tej ilości nie sprzedajemy w tym zleceniu (brak zgłoszony zamawiającemu). */
    brak_ilosc?: number
  }[]
  /** Braki godzin: część przepracowanych godzin z komórki siatki, której zamawiający nie założył. */
  braki_godzin?: { ilosc_rbg: number; cennik_pozycje: PozycjaCennika | null }[]
}

/** Linia rozliczenia; `brak` = nie sprzedajemy jej w tym zleceniu (w XLSX i podglądzie na czerwono). */
export interface LiniaSap {
  wiersz: WierszSap
  brak: boolean
}

/** Wszystkie pozycje materiałowe cennika (INDEKS_MATERIALU_CENNIK) wg kategorii - do wyboru numeru linii. */
export type MaterialWgKategorii = Map<number, PozycjaCennika>

/**
 * Pod którą kategorią rozliczyć materiał: tą samą, co pierwsza pozycja cennikowa
 * zlecenia (np. remont pompy -> materiał z grupy pomp), a przy samej robociźnie -
 * z grupy "Wynajem pracowników".
 */
function kategoriaMaterialu(z: ZlecenieDoEksportu, materialy: MaterialWgKategorii): PozycjaCennika | undefined {
  const pierwsza = z.pozycje_uslug
    .map((u) => u.cennik_pozycje?.nr_pozycji)
    .find((nr): nr is number => nr !== undefined && nr !== GRUPA_ROBOCIZNY && materialy.has(nr))
  return materialy.get(pierwsza ?? GRUPA_ROBOCIZNY) ?? materialy.get(GRUPA_ROBOCIZNY)
}

/**
 * Wszystkie linie rozliczenia razem z brakami. Brak godzin to część godzin z komórki siatki: wiersz
 * robocizny dzieli się na sprzedaną część i linię braku zaraz pod nią (ten sam indeks i cena).
 * Materiał oznaczony jako brak idzie w całości jako linia braku.
 */
export function liniiSap(z: ZlecenieDoEksportu, materialy: MaterialWgKategorii): LiniaSap[] {
  const linie: LiniaSap[] = []
  const dodaj = (wiersz: WierszSap, brak = false) => linie.push({ wiersz, brak })
  // Pozycje z cennika wg kategorii i linii; pozycje spoza cennika na końcu, w kolejności wpisu.
  const klucz = (u: ZlecenieDoEksportu['pozycje_uslug'][number]) =>
    u.cennik_pozycje ? u.cennik_pozycje.nr_pozycji * 100000 + u.cennik_pozycje.numer_linii : 1e12 + u.kolejnosc
  const uslugi = [...z.pozycje_uslug].sort((a, b) => klucz(a) - klucz(b))
  const braki = (z.braki_godzin ?? []).map((b) => ({ cennik_pozycja_id: b.cennik_pozycje?.id ?? null, ilosc_rbg: Number(b.ilosc_rbg) }))
  const { naWiersz, nadwyzka } = przydzielBrakiUslug(uslugi, braki)
  for (const u of uslugi) {
    const c = u.cennik_pozycje
    const brak = naWiersz.get(u) ?? 0
    const sprzedane = Number(u.ilosc) - brak
    const wiersz = (ilosc: number): WierszSap => c
      ? [u.nr_linii_sap ?? z.linia_uslugi ?? null, c.indeks_sap, c.opis.slice(0, MAKS_KROTKI_TEKST), ilosc, null, c.jm,
          cenaUslugi(u, Number(u.cena)), wartoscUslugi({ ...u, ilosc }, Number(u.cena)), null, null, null]
      : [u.nr_linii_sap ?? z.linia_uslugi ?? null, u.wlasny_indeks ?? '', (u.wlasny_opis ?? '').slice(0, MAKS_KROTKI_TEKST), ilosc, null,
          u.wlasna_jm ?? 'JD', cenaUslugi(u, Number(u.cena)), wartoscUslugi({ ...u, ilosc }, Number(u.cena)), null, null, null]
    if (sprzedane > 0 || !brak) dodaj(wiersz(sprzedane))
    if (brak) dodaj(wiersz(brak), true)
  }
  // Brak bez przepracowanych godzin w tej komórce (stare wpisy) - linia braku po cenie z cennika.
  for (const b of z.braki_godzin ?? []) {
    const c = b.cennik_pozycje
    const ile = c ? nadwyzka.get(c.id) : undefined
    if (!c || !ile) continue
    nadwyzka.delete(c.id)
    dodaj([z.linia_uslugi ?? null, c.indeks_sap, c.opis.slice(0, MAKS_KROTKI_TEKST), ile, null, c.jm, Number(c.cena), grosze(ile * Number(c.cena)), null, null, null], true)
  }
  const mat = kategoriaMaterialu(z, materialy)
  for (const m of [...z.pozycje_materialowe].sort((a, b) => a.kolejnosc - b.kolejnosc)) {
    if (czyMaterialKlienta(m.dostawca)) continue
    // Brak części ilości: linia sprzedana (reszta) + linia braku (brakujące sztuki) z tą samą ceną jednostkową.
    const { sprzedane, brak } = podzialMaterialu(m)
    const wiersz = (wartosc: number, ilosc: number): WierszSap => [
      z.linia_materialy ?? null, INDEKS_MATERIALU, m.nazwa.slice(0, MAKS_KROTKI_TEKST), wartosc, null,
      mat?.jm ?? 'JD', 1, wartosc, cenaJednMaterialu(m), ilosc, null,
    ]
    if (sprzedane.ilosc > 0 || !brak.ilosc) dodaj(wiersz(sprzedane.wartosc, sprzedane.ilosc))
    if (brak.ilosc) dodaj(wiersz(brak.wartosc, brak.ilosc), true)
  }
  for (const u of [...(z.uslugi_obce ?? [])].sort((a, b) => a.kolejnosc - b.kolejnosc)) {
    const wartosc = wartoscUslugiObcej(u)
    dodaj([
      u.nr_linii_sap ?? z.linia_uslugi ?? null, INDEKS_USLUGI_OBCEJ, u.opis.slice(0, MAKS_KROTKI_TEKST), wartosc, null,
      'JD', 1, wartosc, null, null, null,
    ])
  }
  return linie
}

/** Przydział braków godzin do pozycji zlecenia (po id stawki z cennika). */
function przydzielBrakiUslug(uslugi: ZlecenieDoEksportu['pozycje_uslug'], braki: { cennik_pozycja_id: number | null; ilosc_rbg: number }[]) {
  const opisane = uslugi.map((u) => ({ u, cennik_pozycja_id: u.cennik_pozycje?.id ?? null, ilosc: Number(u.ilosc), mpk_wykonawcy: u.mpk_wykonawcy }))
  const { naWiersz, nadwyzka } = przydzielBraki(opisane, braki)
  const naUsluge = new Map<ZlecenieDoEksportu['pozycje_uslug'][number], number>()
  for (const [o, ile] of naWiersz) naUsluge.set(o.u, ile)
  return { naWiersz: naUsluge, nadwyzka }
}

/** Linie do sprzedaży (bez braków) - to, co idzie do SAP i do schowka. */
export function wierszeSap(z: ZlecenieDoEksportu, materialy: MaterialWgKategorii): WierszSap[] {
  return liniiSap(z, materialy).filter((l) => !l.brak).map((l) => l.wiersz)
}

/** Czy zlecenie zawiera pozycje spoza cennika - dział handlowy powinien je sprawdzić. */
export function maPozycjeSpozaCennika(z: ZlecenieDoEksportu) {
  return z.pozycje_uslug.some((u) => !u.cennik_pozycje)
}

export function sumaWierszy(wiersze: WierszSap[]) {
  return grosze(wiersze.reduce((s, w) => s + w[7], 0))
}

/** Tekst do schowka: bez nagłówka, tabulatory, przecinek dziesiętny - gotowe do Ctrl+V w SAP. */
export function tekstDoSchowka(wiersze: WierszSap[]) {
  const komorka = (v: KomorkaSap) =>
    v === null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : v.replace(/[\t\n\r]/g, ' ')
  return wiersze.map((w) => ukladFiori(w).map(komorka).join('\t')).join('\r\n')
}

export function etykietaZamowienia(z: Pick<ZlecenieDoEksportu, 'nr_zamowienia' | 'pozycja_zamowienia'>) {
  return `${z.nr_zamowienia ?? 'bez numeru'}${z.pozycja_zamowienia ? `-${z.pozycja_zamowienia}` : ''}`
}

const SZEROKOSCI_SAP = [11, 13, 42, 10, 11, 10, 10, 16]

const STYL_NAGLOWKA = {
  font: { bold: true },
  fill: { fgColor: { rgb: 'EEF9C4' } },
  border: { bottom: { style: 'thin', color: { rgb: '8FAE0F' } } },
}

/**
 * Plik XLSX: arkusz "Zestawienie" + jeden arkusz na zlecenie (nazwa = nr zamówienia),
 * bo w SAP rozliczenie wprowadza się osobno dla każdego zamówienia.
 */
/** Wiersze arkusza "Szczegóły": całe rozliczenie zlecenia, także to, czego nie ma w układzie SAP. */
export const KOLUMNY_SZCZEGOLOW = [
  'Nr zamówienia', 'Zlecenie', 'MPK', 'Rodzaj', 'Nr linii SAP', 'Indeks SAP', 'Opis', 'Ilość', 'JM',
  'Cena', 'Wartość', 'Zakup (materiał)', 'Narzut %', 'Narzut [zł]', 'Dokument (PZ/FZ)', 'Dostarczył',
] as const

/** Rodzaj wiersza w arkuszu „Szczegóły” dla braków - po nim XLSX koloruje wiersz na czerwono. */
const PREFIKS_BRAKU = 'Brak'

export function wierszeSzczegolow(z: ZlecenieDoEksportu): (string | number | null)[][] {
  const nr = etykietaZamowienia(z)
  const wynik: (string | number | null)[][] = []
  const braki = (z.braki_godzin ?? []).map((b) => ({ cennik_pozycja_id: b.cennik_pozycje?.id ?? null, ilosc_rbg: Number(b.ilosc_rbg) }))
  const { naWiersz, nadwyzka } = przydzielBrakiUslug(z.pozycje_uslug, braki)
  for (const u of z.pozycje_uslug) {
    const c = u.cennik_pozycje
    const rodzaj = !c ? 'Spoza cennika'
      : c.nr_pozycji === GRUPA_ROBOCIZNY ? (u.mpk_wykonawcy ? `Kooperacja ${u.mpk_wykonawcy} (rbg)` : 'Robocizna wg rbg')
      : u.mpk_wykonawcy ? `Usługa wewnętrzna ${u.mpk_wykonawcy}` : 'Robocizna wg cennika'
    const brak = naWiersz.get(u) ?? 0
    const wiersz = (rodzajWiersza: string, ilosc: number) => [
      nr, z.nazwa, z.mpk, rodzajWiersza, u.nr_linii_sap ?? z.linia_uslugi ?? null, c?.indeks_sap ?? u.wlasny_indeks ?? '',
      c?.opis ?? u.wlasny_opis ?? '', ilosc, c?.jm ?? u.wlasna_jm ?? '',
      cenaUslugi(u, Number(u.cena)), wartoscUslugi({ ...u, ilosc }, Number(u.cena)), null,
      u.doplata_proc ? u.doplata_proc : null, null, null, null,
    ]
    if (Number(u.ilosc) - brak > 0 || !brak) wynik.push(wiersz(rodzaj, Number(u.ilosc) - brak))
    if (brak) wynik.push(wiersz(`${PREFIKS_BRAKU} godzin (nie sprzedane)`, brak))
  }
  for (const b of z.braki_godzin ?? []) {
    const c = b.cennik_pozycje
    const ile = c ? nadwyzka.get(c.id) : undefined
    if (!c || !ile) continue
    nadwyzka.delete(c.id)
    wynik.push([nr, z.nazwa, z.mpk, `${PREFIKS_BRAKU} godzin (nie sprzedane)`, z.linia_uslugi ?? null, c.indeks_sap, c.opis, ile, c.jm,
      Number(c.cena), grosze(ile * Number(c.cena)), null, null, null, null, null])
  }
  for (const m of [...z.pozycje_materialowe].sort((a, b) => a.kolejnosc - b.kolejnosc)) {
    const materialKlienta = czyMaterialKlienta(m.dostawca)
    const dostawca = materialKlienta ? (nazwaKlienta() || 'Klient') : m.dostawca === 'bioerg' ? 'Bioerg' : m.dostawca
    if (materialKlienta) {
      wynik.push([nr, z.nazwa, z.mpk, `Materiał ${nazwaKlienta() || 'klienta'} (bez rozliczenia)`, null, '', m.nazwa, Number(m.ilosc), m.jm ?? '',
        0, 0, 0, 0, 0, m.numer_faktury ?? '', dostawca])
      continue
    }
    const { sprzedane, brak } = podzialMaterialu(m)
    const wiersz = (rodzaj: string, czesc: { ilosc: number; wartosc: number; zakup: number }) => [
      nr, z.nazwa, z.mpk, rodzaj, z.linia_materialy ?? null, INDEKS_MATERIALU, m.nazwa, czesc.ilosc, m.jm ?? '',
      cenaJednMaterialu(m), czesc.wartosc, czesc.zakup, m.narzut_proc, grosze(czesc.wartosc - czesc.zakup), m.numer_faktury ?? '', dostawca,
    ]
    if (sprzedane.ilosc > 0 || !brak.ilosc) wynik.push(wiersz('Materiał', sprzedane))
    if (brak.ilosc) wynik.push(wiersz(`${PREFIKS_BRAKU} materiału (nie sprzedany)`, brak))
  }
  for (const u of [...(z.uslugi_obce ?? [])].sort((a, b) => a.kolejnosc - b.kolejnosc)) {
    const wartosc = wartoscUslugiObcej(u)
    wynik.push([
      nr, z.nazwa, z.mpk, 'Usługa obca', u.nr_linii_sap ?? z.linia_uslugi ?? null, INDEKS_USLUGI_OBCEJ, u.opis, 1, 'JD',
      wartosc, wartosc, u.wartosc_zakupu, u.narzut_proc, grosze(wartosc - u.wartosc_zakupu), u.numer_faktury ?? '', u.wykonawca ?? '',
    ])
  }
  return wynik
}

/**
 * Plik XLSX - na pierwszym arkuszu od razu wszystko, co trzeba wkleić do SAP:
 *   1. "Linie SAP"   - wszystkie zaznaczone zamówienia jedno pod drugim (nagłówek bloku = zamówienie),
 *   2. "Szczegóły"   - całe rozliczenie: cennik, roboczogodziny, materiał z zakupem/narzutem/dokumentem,
 *   3. "Zestawienie" - jedno zamówienie = jeden wiersz z sumą,
 *   4. arkusz na każde zamówienie - sam układ SAP, do kopiowania 1:1.
 */
export async function plikXlsx(zlecenia: ZlecenieDoEksportu[], materialy: MaterialWgKategorii): Promise<Blob> {
  // Biblioteka XLSX (~700 kB) ładowana dopiero przy eksporcie - kierownicy jej nie potrzebują.
  const { default: XLSX } = await import('xlsx-js-style')
  type Arkusz = ReturnType<typeof XLSX.utils.aoa_to_sheet>
  const wb = XLSX.utils.book_new()
  const styluj = (ws: Arkusz, wiersz: number, kolumn: number, styl: object) => {
    for (let c = 0; c < kolumn; c++) {
      const adres = XLSX.utils.encode_cell({ r: wiersz, c })
      if (ws[adres]) ws[adres].s = styl
    }
  }
  const STYL_BLOKU = { font: { bold: true, sz: 12 }, fill: { fgColor: { rgb: 'DFF3FB' } } }
  // Braki (godziny / materiał niesprzedany w tym zleceniu) - czerwone, żeby nie trafiły do Fiori przez pomyłkę.
  const STYL_BRAKU = { font: { bold: true, color: { rgb: 'C00000' } }, fill: { fgColor: { rgb: 'FDE2E2' } } }
  const wierszeBrakowL: number[] = []

  // 1. Linie SAP - wszystko na jednym arkuszu
  const linie: (string | number | null)[][] = []
  const naglowkiBlokow: number[] = []
  const naglowkiKolumn: number[] = []
  const zestawienie: (string | number)[][] = [['Nr zamówienia', 'Nr AZO', 'Konto', 'MPK', 'Nazwa', 'Dokument', 'Liczba linii', 'Wartość', 'Braki']]
  const arkusze: { nazwa: string; ws: Arkusz }[] = []
  const uzyte = new Set<string>(['Linie SAP', 'Szczegóły', 'Zestawienie'])
  let razem = 0
  let razemBraki = 0
  const kwota = (x: number) => x.toFixed(2).replace('.', ',')

  for (const z of zlecenia) {
    const wszystkie = liniiSap(z, materialy)
    const wiersze = wszystkie.filter((l) => !l.brak).map((l) => l.wiersz)
    const suma = sumaWierszy(wiersze)
    const sumaBrakow = sumaWierszy(wszystkie.filter((l) => l.brak).map((l) => l.wiersz))
    razem += suma
    razemBraki += sumaBrakow
    naglowkiBlokow.push(linie.length)
    linie.push([`Zamówienie ${etykietaZamowienia(z)}  ·  ${z.nazwa}  ·  MPK ${z.mpk}  ·  razem ${kwota(suma)} zł`
      + (sumaBrakow ? `  ·  braki (na czerwono, nie sprzedajemy) ${kwota(sumaBrakow)} zł` : '')])
    naglowkiKolumn.push(linie.length)
    linie.push([...KOLUMNY_SAP])
    for (const l of wszystkie) {
      if (l.brak) wierszeBrakowL.push(linie.length)
      linie.push(ukladFiori(l.wiersz))
    }
    linie.push([])
    zestawienie.push([etykietaZamowienia(z), z.nr_azo ?? '', z.konto ?? '', z.mpk, z.nazwa, z.dokument ?? '', wiersze.length, suma, sumaBrakow || ''])

    const ws = XLSX.utils.aoa_to_sheet([[...KOLUMNY_SAP], ...wszystkie.map((l) => ukladFiori(l.wiersz))])
    ws['!cols'] = SZEROKOSCI_SAP.map((wch) => ({ wch }))
    styluj(ws, 0, KOLUMNY_SAP.length, STYL_NAGLOWKA)
    wszystkie.forEach((l, i) => { if (l.brak) styluj(ws, i + 1, KOLUMNY_SAP.length, STYL_BRAKU) })
    // Nazwa arkusza: max 31 znaków, bez znaków zabronionych, unikalna.
    let nazwa = etykietaZamowienia(z).replace(/[\\/?*[\]:]/g, '_').slice(0, 28)
    let n = 2
    while (uzyte.has(nazwa)) nazwa = `${nazwa.slice(0, 26)}_${n++}`
    uzyte.add(nazwa)
    arkusze.push({ nazwa, ws })
  }
  zestawienie.push(['RAZEM', '', '', '', '', '', '', grosze(razem), grosze(razemBraki) || ''])

  const wsL = XLSX.utils.aoa_to_sheet(linie)
  wsL['!cols'] = SZEROKOSCI_SAP.map((wch) => ({ wch }))
  naglowkiBlokow.forEach((r) => styluj(wsL, r, 1, STYL_BLOKU))
  naglowkiKolumn.forEach((r) => styluj(wsL, r, KOLUMNY_SAP.length, STYL_NAGLOWKA))
  wierszeBrakowL.forEach((r) => styluj(wsL, r, KOLUMNY_SAP.length, STYL_BRAKU))
  XLSX.utils.book_append_sheet(wb, wsL, 'Linie SAP')

  // 2. Szczegóły - całe rozliczenie
  const szczegoly = [[...KOLUMNY_SZCZEGOLOW], ...zlecenia.flatMap((z) => wierszeSzczegolow(z))]
  const wsS = XLSX.utils.aoa_to_sheet(szczegoly)
  wsS['!cols'] = [14, 26, 6, 22, 8, 10, 40, 8, 6, 10, 12, 12, 8, 10, 18, 14].map((wch) => ({ wch }))
  styluj(wsS, 0, KOLUMNY_SZCZEGOLOW.length, STYL_NAGLOWKA)
  szczegoly.forEach((w, i) => { if (i > 0 && String(w[3]).startsWith(PREFIKS_BRAKU)) styluj(wsS, i, KOLUMNY_SZCZEGOLOW.length, STYL_BRAKU) })
  XLSX.utils.book_append_sheet(wb, wsS, 'Szczegóły')

  // 3. Zestawienie
  const wsZ = XLSX.utils.aoa_to_sheet(zestawienie)
  wsZ['!cols'] = [16, 16, 16, 6, 50, 30, 12, 14, 12].map((wch) => ({ wch }))
  styluj(wsZ, 0, 9, STYL_NAGLOWKA)
  styluj(wsZ, zestawienie.length - 1, 9, { font: { bold: true } })
  XLSX.utils.book_append_sheet(wb, wsZ, 'Zestawienie')

  // 4. Arkusz na zamówienie
  for (const a of arkusze) XLSX.utils.book_append_sheet(wb, a.ws, a.nazwa)

  const dane = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
  return new Blob([dane], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

export function pobierz(blob: Blob, nazwaPliku: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = nazwaPliku
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
