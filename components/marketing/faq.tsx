import styles from "@/app/page.module.css";

const questions = [
  { question: "Do I have to monitor the whole page?", answer: "No. Morrow checks the whole page by default. You can choose to check only part of it when that is all you need." },
  { question: "What happens when I skip part of a page?", answer: "The capture can still be preserved, but changes that exist only inside ignored regions do not create a change record." },
  { question: "Does Morrow keep evidence of the page it checked?", answer: "Yes. Morrow keeps a copy of the page it checked, so you can go back and see what it saw." },
  { question: "Can I change the monitoring scope later?", answer: "Yes. Monitoring scope can be updated without resetting the page's monitoring history." },
  { question: "What does Morrow show when a change is recorded?", answer: "You see a short summary, the old and new text, and a copy of the page." },
];

export function Faq() {
  return (
    <section className={styles.faqSection} id="faq"><div className={`${styles.container} ${styles.faqInner}`}><div className={styles.faqHeading}><h2>Common questions</h2></div><div className={styles.faqList}>{questions.map((item) => <details key={item.question}><summary>{item.question}<span aria-hidden="true">+</span></summary><p>{item.answer}</p></details>)}</div></div></section>
  );
}
