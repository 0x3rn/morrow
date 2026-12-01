import styles from "@/app/page.module.css";

const useCases = [
  { title: "Prices and plans", items: ["plan prices", "billing periods", "usage limits", "plan names", "enterprise terms"] },
  { title: "Product & features", items: ["feature pages", "solution pages", "enterprise capabilities", "new product claims"] },
  { title: "Home page wording", items: ["main headline", "target audience", "the main promise", "the numbers and claims they use", "button and link wording"] },
  { title: "Policies & terms", items: ["contract language", "cancellation wording", "service terms", "public policy updates"] },
];

export function WatchlistUseCases() {
  return (
    <section className={styles.useCases} id="use-cases"><div className={styles.container}><div className={styles.useCaseHeading}><p className={styles.sectionLabel}>Common pages to monitor</p><h2>Monitor the pages you check most often.</h2></div><div className={styles.useCaseGrid}>{useCases.map((useCase) => <article key={useCase.title}><h3>{useCase.title}</h3><p>Monitor</p><ul>{useCase.items.map((item) => <li key={item}>{item}</li>)}</ul></article>)}</div></div></section>
  );
}
