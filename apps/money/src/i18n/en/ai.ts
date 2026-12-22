/** Receipt photos read by an AI provider (docs/10-ai-api.md): settings card, notes and errors. */
export const ai: Record<string, string> = {
  // Settings
  "AI obrada računa": "AI receipt reading",
  "Pružatelj": "Provider",
  "Model: {model}": "Model: {model}",
  "API ključ": "API key",
  "Spremi ključ": "Save key",
  "Spremljen u sigurnom spremištu sustava": "Saved in the system's secure store",
  "Provjeri ključ": "Check key",
  "Obriši ključ": "Delete key",
  "Zamijeni…": "Replace…",
  "Ključ radi.": "The key works.",
  "Ključ je obrisan s ovog uređaja. Da više nigdje ne vrijedi, opozovi ga i kod pružatelja.":
    "The key was deleted from this device. To make it invalid everywhere, revoke it with the provider too.",
  "API ključ briše se s ovog uređaja, a AI obrada računa se isključuje.":
    "The API key is deleted from this device, and AI receipt reading is turned off.",
  "Šalji fotografije računa na AI obradu": "Send receipt photos to AI",
  "Neobavezno. Kad je uključeno, AI čita stavke s fotografije računa, bira kategorije i po potrebi dijeli trošak. Kad je isključeno, račun se čita samo na ovom uređaju.":
    "Optional. When on, AI reads the items in a receipt photo, picks the categories and splits the expense if needed. When off, receipts are read on this device only.",
  "Trebaš vlastiti API ključ s kreditom (OpenAI: platform.openai.com/api-keys); obradu plaćaš pružatelju, oko 0,001 USD po računu. ChatGPT pretplata ne uključuje API. Provjera ključa šalje samo kratak probni upit.":
    "You need your own API key with credit (OpenAI: platform.openai.com/api-keys); you pay the provider, about 0.001 USD per receipt. A ChatGPT subscription does not include the API. Checking the key sends only a short test question.",
  // What is sent, before turning it on
  "Slanje računa: {name}": "Sending receipts: {name}",
  "Kad slikaš ili otvoriš račun u obrascu za novi trošak, {name} dobiva:": "When you take or open a receipt photo in the new expense form, {name} receives:",
  "fotografiju računa, smanjenu i bez podataka o mjestu snimanja;": "the receipt photo, made smaller and without the place it was taken;",
  "nazive svih kategorija;": "the names of all your categories;",
  "nazive najviše 300 primatelja kojima najčešće plaćaš, među njima i osoba.": "the names of up to 300 payees you pay most often, including people.",
  "Ne šalju se stanja i nazivi tvojih računa (bankovnih, kartica, gotovine) ni transakcije.": "Your balances, account names and transactions are not sent.",
  "Prema uvjetima za API, OpenAI podatke ne koristi za učenje modela, a zbog nadzora zlouporabe može ih čuvati do 30 dana. Ništa se ne sprema u bazu dok ne potvrdiš obrazac.":
    "Under its API terms, OpenAI does not train its models on this data and may keep it for up to 30 days to monitor abuse. Nothing is saved in the database until you confirm the form.",
  "Uključi": "Turn on",
  // New expense
  "Fotografija se šalje na obradu: {name}. Isključuje se u Postavkama.": "The photo is sent to {name}. You can turn this off in Settings.",
  "Čeka se odgovor: {name}…": "Waiting for {name}…",
  "Račun je pročitao {name}. Provjeri podatke prije spremanja.": "The receipt was read by {name}. Check the details before saving.",
  "AI nije pročitao račun, pa se koristi čitanje na uređaju. {reason}": "The AI did not read the receipt, so the reading on this device is used. {reason}",
  "AI i čitanje na uređaju ne slažu se oko iznosa: {ai} i {local}. Upisan je prvi.": "AI and the reading on this device disagree on the amount: {ai} and {local}. The first is filled in.",
  "AI i čitanje na uređaju ne slažu se oko datuma: {ai} i {local}. Upisan je prvi.": "AI and the reading on this device disagree on the date: {ai} and {local}. The first is filled in.",
  "Stavke se ne zbrajaju u iznos računa (razlika {diff}), pa nema splita; upisana je samo najveća kategorija.":
    "The items do not add up to the receipt total (off by {diff}), so there is no split; only the largest category is filled in.",
  "Stavke se razlikuju od iznosa računa za {diff}; razlika je u najvećoj liniji splita.": "The items differ from the receipt total by {diff}; the difference is in the largest split line.",
  "Stavke se razlikuju od iznosa računa za {diff}; provjeri iznos.": "The items differ from the receipt total by {diff}; check the amount.",
  "Neke stavke nemaju kategoriju; otvori split i odaberi je prije spremanja.": "Some items have no category; open the split and choose one before saving.",
  // Errors
  "Nema spremljenog API ključa. Upiši ga u Postavkama.": "No API key is saved. Enter it in Settings.",
  "Ovo ne izgleda kao API ključ. Kopiraj cijeli ključ, bez razmaka.": "This does not look like an API key. Copy the whole key, without spaces.",
  "Sigurno spremište sustava nije dostupno.": "The system's secure store is not available.",
  "Nema veze s AI pružateljem. Provjeri internet.": "The AI provider cannot be reached. Check your internet connection.",
  "AI pružatelj nije odgovorio na vrijeme.": "The AI provider did not answer in time.",
  "AI pružatelj je odbio API ključ ili ključ nema pristup modelu.": "The AI provider refused the API key, or the key may not use this model.",
  "Na računu kod AI pružatelja nema kredita ili je dosegnuto ograničenje potrošnje.": "Your account with the AI provider has no credit left or reached a spending limit.",
  "Previše zahtjeva u kratkom vremenu. Pokušaj ponovno za minutu.": "Too many requests in a short time. Try again in a minute.",
  "AI pružatelj ne radi u ovoj zemlji.": "The AI provider is not available in this country.",
  "AI model nije dostupan ovom API ključu.": "The AI model is not available to this API key.",
  "AI pružatelj trenutačno ima smetnje. Pokušaj ponovno kasnije.": "The AI provider is having problems. Try again later.",
  "AI je odbio obraditi ovu fotografiju.": "The AI refused to read this photo.",
  "AI nije dovršio odgovor.": "The AI did not finish its answer.",
  "Fotografija se ne može pripremiti za slanje.": "The photo cannot be prepared for sending.",
  "AI na fotografiji ne vidi račun.": "The AI sees no receipt in the photo.",
  "AI je vratio neispravan odgovor.": "The AI returned an answer that cannot be used.",
};
