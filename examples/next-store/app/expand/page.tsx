import Expandable from "../../components/expandable";

export default function ExpandPage() {
  return (
    <main>
      <h1>Expand</h1>
      <Expandable>
        <p data-testid="hidden-body">hidden paragraph</p>
      </Expandable>
    </main>
  );
}
