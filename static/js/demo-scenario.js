// Only the local demo needs these examples. Each playback gets fresh
// data for the page language, model lineup and timing of that run.
window.App.demoScenario = Object.freeze({ read: () => ({
  delays: { Anthropic: 1400, DeepSeek: 2500, OpenAI: 2900, Gemini: 3600, Mistral: 4300, Grok: 5000 },
  responses: {
    Anthropic:
`<div class="ai-block">
  <p>If the 12 years are firm, buying is likely the better deal, but not by much, and not for the reason most people think.</p>
  <h4>Why it can work</h4>
  <ul>
    <li>Every repayment is money you keep. Rent is gone, and it tends to rise.</li>
    <li>Buying from your landlord saves the agent’s fee and the move, and you already know the flat and the building.</li>
  </ul>
  <h4>Why it is closer than it looks</h4>
  <ul>
    <li>Tax, notary and land registry are gone the day you sign. The flat needs years just to earn them back.</li>
    <li>You carry the repairs. Ask for the owners’ association’s last three statements and the size of its repair reserve before you agree a price.</li>
  </ul>
  <p>Work out the year in which buying pulls ahead. If it is well before your 12, buy; if it is close, the money does not decide it.</p>
</div>`,

    DeepSeek:
`<div class="ai-block">
  <p>Renting and investing the difference is the more flexible choice, and over 12 years it is often just as good.</p>
  <h4>What speaks for renting</h4>
  <ul>
    <li>Plans change: a job, a child, a separation. Selling within a few years usually costs you the purchase costs and more.</li>
    <li>€70,000 in one flat is a bet on one building in one city. Invested broadly, the same money carries less risk.</li>
    <li>A tenant never pays for a new roof or a new heating system.</li>
  </ul>
  <h4>What it takes</h4>
  <ul>
    <li>Investing the difference every month, for 12 years. A loan makes you save; a savings plan does not.</li>
    <li>A rent that does not run away from you.</li>
  </ul>
  <p>If you are not sure you will really stay 12 years, I would keep renting.</p>
</div>`,

    OpenAI:
`<div class="ai-block">
  <p>The useful question is not whether to buy or rent, but from which year buying pulls ahead. Compare that year with your 12.</p>
  <h4>How to work it out</h4>
  <ul>
    <li>Let both households spend the same each month: the owners pay the loan and the upkeep, the tenants pay rent and invest the rest.</li>
    <li>Each year, compare what the owners own, the flat minus the loan, with what the tenants have saved.</li>
    <li>The owners start behind by the purchase costs; the repayments and the rising rent close the gap.</li>
  </ul>
  <h4>What moves the result most</h4>
  <ul>
    <li>How fast the flat gains in value, and what the savings earn.</li>
    <li>The rate once the fixed period ends.</li>
  </ul>
  <p>Run it with cautious numbers too. If buying only wins with optimistic ones, it does not really win.</p>
</div>`,

    Gemini:
`<div class="ai-block">
  <p>Look at the building and the price before you look at the calculation.</p>
  <ul>
    <li><b>The price</b>: €310,000 is about 28 years of your rent. Above 25 counts as expensive, and that favours renting.</li>
    <li><b>The building</b>: from 1994, it is reaching the age of a new roof, new windows or a new heating system. Ask whether the owners’ association has planned any of it.</li>
    <li><b>The reserve</b>: a small repair reserve today means a special levy later, on top of your monthly payment.</li>
    <li><b>The minutes</b>: read the last three years of owners’ meetings. Disputes and postponed repairs are in there.</li>
    <li><b>Your position</b>: as the sitting tenant you are the easiest buyer your landlord will find. That is worth a lower price.</li>
  </ul>
  <p>If the building is in good shape and the price comes down, buying is a reasonable bet for 12 years.</p>
</div>`,

    Mistral:
`<div class="ai-block">
  <p>Work through it in this order.</p>
  <ol>
    <li>Get the owners’ association’s statements, minutes and repair reserve. They decide what owning really costs.</li>
    <li>Negotiate: as the sitting tenant you save your landlord the agent and the search.</li>
    <li>Calculate year by year what each path leaves you with, including the purchase costs on the first day.</li>
    <li>Find the year in which buying pulls ahead, and compare it with how long you will really stay.</li>
    <li>Ask the bank how much will still be owed after the 15 years, and what a higher rate would cost you then.</li>
  </ol>
  <p>Only buy if it still works with cautious numbers.</p>
</div>`,

    Grok:
`<div class="ai-block">
  <p>Plain take: over 12 years the money is close to a coin toss, so decide on what the money does not show.</p>
  <ul>
    <li>Buying wins if you stay, the flat holds its value and the rate after 15 years is kind to you.</li>
    <li>Renting wins if you really invest the difference and might move sooner than you think.</li>
    <li>A landlord who sells is a signal. Find out why, and what the building needs soon.</li>
    <li>Do not stretch for it: the monthly payment should still feel easy in a bad year.</li>
  </ul>
  <p>If you both would rather own than invest, that is a fine reason to buy. Just know it is a preference, not a sure profit.</p>
</div>`
  },
  // The tax assumption and its consequence are one edit. Accepting just
  // the tax would leave the wrong decision in the very next words.
  answer:
`<div class="ai-answer">
  <p>At 3.5% property transfer tax, buying comes out about €9,200 ahead after 12 years.</p>
  <p>I assumed the flat gains 1.5% a year. I used a 3.6% mortgage rate throughout.</p>
</div>`,
  corrected: "At 5.5% property transfer tax, renting comes out about €745 ahead after 12 years.",
  notes: [
    {
      model: "Anthropic",
      kind: "wrong",
      anchor: "At 3.5% property transfer tax, buying comes out about €9,200 ahead after 12 years.",
      target: "3.5% property transfer tax",
      note: "Saxony charges 5.5%, not 3.5%. On a €310,000 flat that adds €6,200 to the purchase costs."
    },
    {
      model: "DeepSeek",
      kind: "doubtful",
      anchor: "I assumed the flat gains 1.5% a year.",
      target: "1.5% a year",
      note: "The result depends on local prices. With the corrected tax and only 1% annual growth, buying would pull ahead in year 26."
    },
    {
      model: "Anthropic",
      kind: "incomplete",
      anchor: "I used a 3.6% mortgage rate throughout.",
      target: "3.6% mortgage rate throughout",
      note: "The bank guarantees that rate for 15 years. With the corrected tax, about €161,000 would still need refinancing then."
    }
  ]
}) });
