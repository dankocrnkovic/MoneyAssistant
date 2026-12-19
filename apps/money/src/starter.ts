import type { StarterCategory } from "@money/db";
import { getLang } from "./i18n/index.ts";

/** Categories a new, empty database starts with (in the interface language). */
export function starterCategories(): { roots: { income: string; expense: string }; categories: StarterCategory[] } {
  if (getLang() === "hr") {
    return {
      roots: { income: "PRIHODI", expense: "RASHODI" },
      categories: [
        { kind: "expense", name: "Hrana", children: ["Namirnice", "Restorani"] },
        { kind: "expense", name: "Stanovanje", children: ["Najam", "Struja", "Plin", "Voda", "Održavanje"] },
        { kind: "expense", name: "Režije i pretplate", children: ["Internet", "Mobitel", "TV i streaming"] },
        { kind: "expense", name: "Prijevoz", children: ["Gorivo", "Održavanje auta", "Javni prijevoz", "Parking"] },
        { kind: "expense", name: "Zdravlje" },
        { kind: "expense", name: "Osiguranje" },
        { kind: "expense", name: "Odjeća" },
        { kind: "expense", name: "Slobodno vrijeme", children: ["Putovanja", "Hobiji"] },
        { kind: "expense", name: "Pokloni" },
        { kind: "expense", name: "Bankovne naknade" },
        { kind: "expense", name: "Ostali rashodi" },
        { kind: "income", name: "Plaća" },
        { kind: "income", name: "Kamate" },
        { kind: "income", name: "Pokloni primljeni" },
        { kind: "income", name: "Ostali prihodi" },
      ],
    };
  }
  return {
    roots: { income: "INCOME", expense: "EXPENSE" },
    categories: [
      { kind: "expense", name: "Food", children: ["Groceries", "Dining out"] },
      { kind: "expense", name: "Housing", children: ["Rent", "Electricity", "Gas", "Water", "Maintenance"] },
      { kind: "expense", name: "Bills & subscriptions", children: ["Internet", "Mobile phone", "TV & streaming"] },
      { kind: "expense", name: "Transportation", children: ["Fuel", "Car maintenance", "Public transport", "Parking"] },
      { kind: "expense", name: "Health" },
      { kind: "expense", name: "Insurance" },
      { kind: "expense", name: "Clothing" },
      { kind: "expense", name: "Leisure", children: ["Travel", "Hobbies"] },
      { kind: "expense", name: "Gifts" },
      { kind: "expense", name: "Bank charges" },
      { kind: "expense", name: "Other expenses" },
      { kind: "income", name: "Salary" },
      { kind: "income", name: "Interest" },
      { kind: "income", name: "Gifts received" },
      { kind: "income", name: "Other income" },
    ],
  };
}
