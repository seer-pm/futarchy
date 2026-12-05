import HomePage from "../components/futarchyFi/home/HomePage";

export default function Home() {
  return <HomePage />;
}

export async function getStaticProps() {
  return {
    props: {},
  };
}
