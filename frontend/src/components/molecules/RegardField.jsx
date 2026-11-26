// How a character feels about the person, from despising them (−2) to in love (+2). The story
// engine uses it to decide how they take the person's own hard moments: with concern, or as
// something aimed at them. Saves once the slider has been still for a moment.
import { useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Row, Text, View } from "../../ui/primitives/index.js";
import { DialSlider } from "../atoms/index.js";
import { FormField } from "./FormField.jsx";

const SAVE_DELAY_MS = 400;
const REGARD_WORDS = [
  { atLeast: 1.5, word: "In love with you" },
  { atLeast: 0.5, word: "Fond of you" },
  { atLeast: -0.5, word: "Neutral" },
  { atLeast: -1.5, word: "Dislikes you" },
  { atLeast: -Infinity, word: "Despises you" },
];
const HINT =
  "Decides how they take your own hard moments: someone who loves you meets them with concern; " +
  "someone who despises you may not.";

const Ends = styled(Row)`
  justify-content: space-between;
  color: ${({ theme }) => theme.colors.muted};
  font-size: ${({ theme }) => theme.fontSizes.small};
`;

const Current = styled(Text)`
  font-weight: 600;
`;

function regardWord(value) {
  return REGARD_WORDS.find((entry) => value >= entry.atLeast).word;
}

export function RegardField({ characterName, value, onSave }) {
  const [regard, setRegard] = useState(value);
  const savedRegard = useRef(value);
  // The latest onSave, so a parent passing a new function each render doesn't restart the wait.
  const saveRegard = useRef(onSave);
  saveRegard.current = onSave;
  useEffect(() => {
    setRegard(value);
    savedRegard.current = value;
  }, [value]);
  useEffect(() => {
    if (regard === savedRegard.current) {
      return undefined;
    }
    const timer = setTimeout(() => {
      savedRegard.current = regard;
      saveRegard.current(regard);
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [regard]);

  const label = `How ${characterName} feels about you`;
  return (
    <FormField label={label} hint={HINT}>
      <View>
        <Current>{regardWord(regard)}</Current>
        <DialSlider value={regard} accessibilityLabel={label} onValueChange={setRegard} />
        <Ends>
          <Text>Despises you</Text>
          <Text>In love with you</Text>
        </Ends>
      </View>
    </FormField>
  );
}
